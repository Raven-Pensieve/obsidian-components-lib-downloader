import { SetupGuidePanel } from "@src/components/SetupGuidePanel";
import { LL } from "@src/i18n/i18n";
import { getPresetLabel } from "@src/i18n/preset";
import CPlugin from "@src/main";
import { FeishuAttachment, FeishuLibraryCard } from "@src/types/feishu";
import {
	DEFAULT_AUTHOR_FIELD_PATTERN,
	DEFAULT_DATE_FIELD_PATTERN,
	DEFAULT_PREVIEW_GROUP_PATTERN,
	FeishuLibraryPreset,
	FeishuLibraryPresetIcon,
	getPresetConfig,
	LibraryViewLayout,
	listPresetEntries,
} from "@src/types/types";
import {
	ChevronLeft,
	ChevronRight,
	Clock3,
	Columns3,
	Copy,
	Download,
	ExternalLink,
	FolderOpen,
	FolderSync,
	Grid3X3,
	ImageIcon,
	LayoutGrid,
	LayoutList,
	Library,
	Link2,
	LucideIcon,
	Package,
	PenSquare,
	Shapes,
} from "lucide-react";
import { ItemView, Notice, WorkspaceLeaf } from "obsidian";
import {
	CSSProperties,
	memo,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createRoot, Root } from "react-dom/client";

export const LIBRARY_VIEW_TYPE = "components-lib-downloader-view";

export class LibraryView extends ItemView {
	plugin: CPlugin;
	activePreset: FeishuLibraryPreset;
	cardsByPreset: Partial<Record<FeishuLibraryPreset, FeishuLibraryCard[]>> =
		{};
	loading = false;
	root?: Root;

	constructor(leaf: WorkspaceLeaf, plugin: CPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.activePreset = plugin.defaultLibraryPreset;
	}

	getViewType() {
		return LIBRARY_VIEW_TYPE;
	}

	getDisplayText() {
		return LL.plugin.viewDisplayText();
	}

	getIcon() {
		return "layout-grid";
	}

	async onOpen() {
		this.contentEl.empty();
		this.contentEl.addClass("cld-library-view-host");
		this.root = createRoot(this.contentEl);
		if (!hasFeishuCredentials(this.plugin)) {
			this.renderReactView();
			return;
		}

		// 优先用插件级缓存即时渲染，避免每次重开视图都走 loading + 全量拉取。
		// 预填所有已缓存 preset，切换 tab 时也能直接命中本视图缓存。
		for (const preset of Object.keys(
			this.plugin.libraryRecordsCache,
		) as Array<FeishuLibraryPreset>) {
			const cards = this.plugin.getCachedLibraryCards(preset);
			if (cards && cards.length > 0) {
				this.cardsByPreset[preset] = cards;
			}
		}

		const hasCached =
			this.cardsByPreset[this.activePreset] &&
			this.cardsByPreset[this.activePreset]!.length > 0;

		if (hasCached) {
			// 有缓存：立即渲染，再后台 delta 刷新（不显示 loading 骨架）
			this.renderReactView();
			if (this.plugin.settings.feishu.refresh.autoRefreshOnPresetSwitch) {
				void this.silentRefreshActivePreset();
			}
		} else {
			// 无缓存：只能走 loading + 强制拉取
			await this.refreshActivePreset();
		}
	}

	async onClose() {
		this.root?.unmount();
	}

	async setActivePreset(preset: FeishuLibraryPreset) {
		this.activePreset = preset;
		if (!hasFeishuCredentials(this.plugin)) {
			this.renderReactView();
			return;
		}
		if (!this.cardsByPreset[preset]) {
			await this.refreshActivePreset();
			return;
		}

		// 缓存命中：先用缓存渲染（保持切换流畅），再后台 delta 刷新
		this.renderReactView();
		if (this.plugin.settings.feishu.refresh.autoRefreshOnPresetSwitch) {
			void this.silentRefreshActivePreset();
		}
	}

	/**
	 * 后台静默刷新：调用 loadLibraryCards 走 TTL + delta 检测；
	 * 只有当数据真的变化时才会触发一次 re-render。
	 */
	async silentRefreshActivePreset() {
		if (!hasFeishuCredentials(this.plugin)) {
			return;
		}
		try {
			const nextCards = await this.plugin.loadLibraryCards(
				this.activePreset,
				false,
				{ silentDelta: true },
			);
			const current = this.cardsByPreset[this.activePreset];
			if (!current || !areCardsEqualByRecord(current, nextCards)) {
				this.cardsByPreset[this.activePreset] = nextCards;
				this.renderReactView();
			}
		} catch (error) {
			console.warn(
				"[components-lib-downloader] Silent background refresh failed",
				error,
			);
		}
	}

	async refreshActivePreset() {
		if (!hasFeishuCredentials(this.plugin)) {
			this.loading = false;
			this.renderReactView();
			return;
		}

		this.loading = true;
		this.renderReactView();
		try {
			this.cardsByPreset[this.activePreset] =
				await this.plugin.loadLibraryCards(
					this.activePreset,
					true, // 用户手动点击刷新，强制全量拉取并绕过 TTL
				);
		} catch (error) {
			new Notice(
				error instanceof Error
					? error.message
					: LL.common.loadingFailed(),
			);
		} finally {
			this.loading = false;
			this.renderReactView();
		}
	}

	private renderReactView() {
		this.root?.render(
			<LibraryViewApp
				plugin={this.plugin}
				activePreset={this.activePreset}
				cards={this.cardsByPreset[this.activePreset] ?? []}
				loading={this.loading}
				lastSyncedAt={this.plugin.getLibraryCachedAt(this.activePreset)}
				onPresetChange={(preset) => {
					void this.setActivePreset(preset);
				}}
				onRefresh={() => {
					void this.refreshActivePreset();
				}}
				onEditDownloadPath={async (preset) => {
					const updated =
						await this.plugin.promptDownloadPathUpdate(preset);
					if (updated) {
						this.renderReactView();
					}
				}}
				onDownload={(recordId, attachment) => {
					void this.plugin.downloadLibraryAttachment(
						this.activePreset,
						recordId,
						attachment,
					);
				}}
			/>,
		);
	}
}

type LibraryViewAppProps = {
	plugin: CPlugin;
	activePreset: FeishuLibraryPreset;
	cards: FeishuLibraryCard[];
	loading: boolean;
	lastSyncedAt: number | null;
	onPresetChange: (preset: FeishuLibraryPreset) => void;
	onRefresh: () => void;
	onEditDownloadPath: (preset: FeishuLibraryPreset) => Promise<void>;
	onDownload: (recordId: string, attachment: FeishuAttachment) => void;
};

type CardSortMode = "updated-desc" | "updated-asc" | "title-asc" | "title-desc";

const LAYOUT_OPTIONS: Array<{
	mode: LibraryViewLayout;
	icon: LucideIcon;
	label: () => string;
}> = [
	{ mode: "masonry", icon: Columns3, label: () => LL.view.layout.masonry() },
	{ mode: "grid", icon: LayoutGrid, label: () => LL.view.layout.grid() },
	{ mode: "list", icon: LayoutList, label: () => LL.view.layout.list() },
];

function LibraryViewApp(props: LibraryViewAppProps) {
	const presetInfo = getPresetConfig(props.activePreset);
	const presetLabel = getPresetLabel(props.activePreset);
	const hasCredentials = hasFeishuCredentials(props.plugin);
	const [sortMode, setSortMode] = useState<CardSortMode>("updated-desc");
	const [layout, setLayout] = useState<LibraryViewLayout>(
		props.plugin.settings.view.layout,
	);
	const [lightbox, setLightbox] = useState<{
		images: string[];
		index: number;
		title: string;
	} | null>(null);
	const gridRef = useRef<HTMLElement | null>(null);
	const [columnCount, setColumnCount] = useState(1);
	const downloadPath = props.plugin.getDownloadPathDisplay(
		props.activePreset,
	);
	// 排序结果 memo 化:props.cards 引用未变(插件侧按 records 引用复用)且
	// 排序方式不变时,列数组引用保持稳定,下游 masonry memo 与卡片 memo 才能生效
	const sortedCards = useMemo(
		() => sortCards(props.cards, sortMode),
		[props.cards, sortMode],
	);
	const masonryColumnCount = layout === "masonry" ? columnCount : 1;
	const sortedCardColumns = useMemo(
		() => buildMasonryColumns(sortedCards, masonryColumnCount),
		[sortedCards, masonryColumnCount],
	);
	const handlePreview = useCallback(
		(images: string[], index: number, title: string) =>
			setLightbox({ images, index, title }),
		[],
	);
	const handleLayoutChange = useCallback(
		(mode: LibraryViewLayout) => {
			setLayout(mode);
			// 持久化到设置,重开视图时沿用;写盘失败不影响本次切换
			void props.plugin.settingsStore.updateSettingByPath(
				"view.layout",
				mode,
			);
		},
		[props.plugin],
	);

	// 监听 plugin 的缓存更新事件（后台 delta 刷新命中变化时触发）
	const [, forceRerender] = useState(0);
	useEffect(() => {
		const unsubscribe = props.plugin.onLibraryCacheUpdated(
			(updatedPreset) => {
				if (updatedPreset === props.activePreset) {
					forceRerender((n) => n + 1);
				}
			},
		);
		return unsubscribe;
	}, [props.plugin, props.activePreset]);

	useEffect(() => {
		const element = gridRef.current;
		if (!element) {
			return;
		}

		const updateColumns = () => {
			const nextCount = getMasonryColumnCount(element.clientWidth);
			setColumnCount((current) =>
				current === nextCount ? current : nextCount,
			);
		};

		updateColumns();

		const observer = new ResizeObserver(() => {
			updateColumns();
		});
		observer.observe(element);

		return () => {
			observer.disconnect();
		};
		// loading/layout 切换会换掉挂载 gridRef 的 section,需要重新 observe
	}, [layout, props.loading]);

	return (
		<div className="cld-library-view">
			<section className="cld-hero-card">
				<div className="cld-hero-copy">
					<div className="cld-eyebrow">
						<Library size={36} />
						<span>{presetLabel}</span>
					</div>
				</div>
				<div className="cld-hero-meta">
					<div className="cld-hero-meta-pills">
						<div className="cld-meta-pill">
							<Grid3X3 size={14} />
							<span>
								{LL.view.fileCount({
									count: props.cards.length,
								})}
							</span>
						</div>
						<div className="cld-meta-pill">
							<Link2 size={14} />
							<span>{presetLabel}</span>
						</div>
						<SyncStatusPill lastSyncedAt={props.lastSyncedAt} />
						{presetInfo.contributeUrl ? (
							<a
								className="cld-meta-pill cld-meta-pill-link"
								href={presetInfo.contributeUrl}
								target="_blank"
								rel="noreferrer"
								title={LL.view.hero.contribute()}
							>
								<PenSquare size={14} />
								<span>{LL.view.hero.contribute()}</span>
							</a>
						) : null}
					</div>
					<div className="cld-hero-link-row">
						<div className="cld-hero-link-box">
							<code>{presetInfo.wikiUrl}</code>
						</div>
						<a
							className="cld-hero-link-button"
							href={presetInfo.wikiUrl}
							target="_blank"
							rel="noreferrer"
							title={LL.view.hero.openWikiLink()}
						>
							<ExternalLink size={14} />
						</a>
					</div>
				</div>
			</section>

			<section className="cld-hero-actions">
				<div className="cld-tabbar">
					{listPresetEntries().map(([presetKey]) => (
						<button
							key={presetKey}
							type="button"
							className={
								presetKey === props.activePreset
									? "cld-tab is-active"
									: "cld-tab"
							}
							onClick={() => props.onPresetChange(presetKey)}
						>
							<PresetIcon preset={presetKey} />
							<span>{getPresetLabel(presetKey)}</span>
						</button>
					))}
				</div>

				<div className="cld-toolbar">
					<button
						type="button"
						className={
							isCacheStale(props.lastSyncedAt)
								? "cld-toolbar-button is-stale"
								: "cld-toolbar-button"
						}
						onClick={props.onRefresh}
						title={
							props.lastSyncedAt
								? LL.view.actions.lastSynced({
										time: formatRelativeTime(
											props.lastSyncedAt,
										),
									})
								: LL.view.actions.refreshCurrentLibrary()
						}
					>
						<FolderSync size={16} />
						<span>{LL.view.actions.refreshCurrentLibrary()}</span>
						{isCacheStale(props.lastSyncedAt) ? (
							<span className="cld-toolbar-stale-dot" />
						) : null}
					</button>
					<button
						type="button"
						className="cld-toolbar-button cld-toolbar-path"
						onClick={() => {
							void props.onEditDownloadPath(props.activePreset);
						}}
						title={downloadPath}
					>
						<FolderOpen size={14} />
						<span className="cld-toolbar-path-label">
							{downloadPath}
						</span>
					</button>
					<label className="cld-sort-control">
						<select
							value={sortMode}
							onChange={(event) =>
								setSortMode(event.target.value as CardSortMode)
							}
						>
							<option value="updated-desc">
								{LL.view.sort.recentlyUpdated()}
							</option>
							<option value="updated-asc">
								{LL.view.sort.earliestUpdated()}
							</option>
							<option value="title-asc">
								{LL.view.sort.titleAsc()}
							</option>
							<option value="title-desc">
								{LL.view.sort.titleDesc()}
							</option>
						</select>
					</label>
					<div className="cld-layout-switch">
						{LAYOUT_OPTIONS.map((option) => {
							const Icon = option.icon;
							return (
								<button
									key={option.mode}
									type="button"
									className={
										option.mode === layout
											? "cld-layout-switch-button is-active"
											: "cld-layout-switch-button"
									}
									title={option.label()}
									aria-label={option.label()}
									onClick={() =>
										handleLayoutChange(option.mode)
									}
								>
									<Icon size={16} />
								</button>
							);
						})}
					</div>
				</div>
			</section>

			{!hasCredentials ? (
				<SetupGuidePanel />
			) : props.loading ? (
				<section
					ref={gridRef}
					className={`cld-library-grid is-${layout}`}
					style={
						{
							"--cld-columns": String(columnCount),
						} as CSSProperties
					}
				>
					{layout === "masonry" ? (
						buildMasonryColumns(
							Array.from({ length: 8 }),
							columnCount,
						).map((column, columnIndex) => (
							<div
								key={columnIndex}
								className="cld-library-column"
							>
								{column.map((item, itemIndex) => (
									<SkeletonCard
										key={`${columnIndex}-${itemIndex}-${String(item)}`}
									/>
								))}
							</div>
						))
					) : (
						<>
							{Array.from({ length: 8 }).map((_, index) => (
								<SkeletonCard key={index} />
							))}
						</>
					)}
				</section>
			) : props.cards.length === 0 ? (
				<section className="cld-empty-state">
					<Package size={32} />
					<h3>{LL.view.emptyState.title()}</h3>
					<p>{LL.view.emptyState.description()}</p>
				</section>
			) : (
				<section
					ref={gridRef}
					className={`cld-library-grid is-${layout}`}
					style={
						{
							"--cld-columns": String(columnCount),
						} as CSSProperties
					}
				>
					{layout === "masonry" ? (
						sortedCardColumns.map((column, columnIndex) => (
							<div
								key={columnIndex}
								className="cld-library-column"
							>
								{column.map((card) => (
									<LibraryCard
										key={card.recordId}
										preset={props.activePreset}
										plugin={props.plugin}
										card={card}
										layout={layout}
										onPreview={handlePreview}
										onDownload={props.onDownload}
									/>
								))}
							</div>
						))
					) : (
						<>
							{sortedCards.map((card) => (
								<LibraryCard
									key={card.recordId}
									preset={props.activePreset}
									plugin={props.plugin}
									card={card}
									layout={layout}
									onPreview={handlePreview}
									onDownload={props.onDownload}
								/>
							))}
						</>
					)}
				</section>
			)}

			{lightbox ? (
				<div
					className="cld-lightbox"
					onClick={() => setLightbox(null)}
					role="button"
					tabIndex={0}
					onKeyDown={(event) => {
						if (
							event.key === "Escape" ||
							event.key === "Enter" ||
							event.key === " "
						) {
							setLightbox(null);
						}

						if (event.key === "ArrowLeft") {
							setLightbox((current) =>
								current
									? {
											...current,
											index: getLoopedIndex(
												current.index - 1,
												current.images.length,
											),
										}
									: null,
							);
						}

						if (event.key === "ArrowRight") {
							setLightbox((current) =>
								current
									? {
											...current,
											index: getLoopedIndex(
												current.index + 1,
												current.images.length,
											),
										}
									: null,
							);
						}
					}}
				>
					<div
						className="cld-lightbox-dialog"
						onClick={(event) => event.stopPropagation()}
					>
						{lightbox.images.length > 1 ? (
							<>
								<button
									type="button"
									className="cld-lightbox-nav is-left"
									onClick={() =>
										setLightbox((current) =>
											current
												? {
														...current,
														index: getLoopedIndex(
															current.index - 1,
															current.images
																.length,
														),
													}
												: null,
										)
									}
								>
									<ChevronLeft size={20} />
								</button>
								<button
									type="button"
									className="cld-lightbox-nav is-right"
									onClick={() =>
										setLightbox((current) =>
											current
												? {
														...current,
														index: getLoopedIndex(
															current.index + 1,
															current.images
																.length,
														),
													}
												: null,
										)
									}
								>
									<ChevronRight size={20} />
								</button>
							</>
						) : null}
						<img
							className="cld-lightbox-image"
							src={lightbox.images[lightbox.index]}
							alt={lightbox.title}
						/>
						<div className="cld-lightbox-title">
							{lightbox.title}
							{lightbox.images.length > 1
								? ` · ${lightbox.index + 1}/${lightbox.images.length}`
								: ""}
						</div>
					</div>
				</div>
			) : null}
		</div>
	);
}

function SkeletonCard() {
	return (
		<div className="cld-library-card is-skeleton">
			<div className="cld-card-cover" />
			<div className="cld-card-body">
				<div className="cld-skeleton-line is-wide" />
				<div className="cld-skeleton-line" />
				<div className="cld-skeleton-line is-short" />
			</div>
		</div>
	);
}

async function copyFieldText(text: string) {
	try {
		await navigator.clipboard.writeText(text);
		new Notice(LL.common.copied());
	} catch {
		new Notice(LL.common.copyFailed());
	}
}

/** 匹配字段值里的 http(s) 链接;排除常见中英文收尾标点,避免把句号括号吞进链接 */
const FIELD_URL_PATTERN = /(https?:\/\/[^\s<>"'）】。，；！？]+)/g;

/**
 * 把字段值渲染为文本 + 可点击链接的混合内容。
 * 非链接部分原样输出(CSS 侧用 pre-wrap 保留换行),链接在新窗口打开。
 */
function renderFieldValueWithLinks(value: string) {
	const parts = value.split(FIELD_URL_PATTERN);
	if (parts.length === 1) {
		return value;
	}

	return parts.map((part, index) =>
		index % 2 === 1 ? (
			<a
				key={index}
				className="cld-card-field-link"
				href={part}
				target="_blank"
				rel="noreferrer"
				title={part}
			>
				{part}
			</a>
		) : (
			part
		),
	);
}

/**
 * memo 化的卡片组件:props 引用稳定时(卡片数组由插件侧按 records 引用复用),
 * lightbox 开关、排序切换等父级 state 变化不再触发全部卡片重渲染。
 */
const LibraryCard = memo(function LibraryCard(props: {
	preset: FeishuLibraryPreset;
	plugin: CPlugin;
	card: FeishuLibraryCard;
	layout: LibraryViewLayout;
	onPreview: (images: string[], startIndex: number, title: string) => void;
	onDownload: (recordId: string, attachment: FeishuAttachment) => void;
}) {
	const authors = useMemo(() => getAuthorNames(props.card), [props.card]);
	const previewAttachments = useMemo(
		() => getPreviewAttachments(props.card),
		[props.card],
	);
	const previewAttachment = previewAttachments[0];
	const visibleFields = getVisibleFields(props.card, props.preset);
	const downloadableGroups = props.card.attachmentGroups.filter(
		(group) => !isPreviewGroup(props.preset, group),
	);
	const [previewIndex, setPreviewIndex] = useState(0);
	const [previewUrls, setPreviewUrls] = useState<string[]>([]);
	const cardRef = useRef<HTMLElement | null>(null);
	const [isInViewport, setIsInViewport] = useState(false);

	// 进入视口(含 300px 预取余量)后才开始拉预览图,触发一次后停止观察
	useEffect(() => {
		const element = cardRef.current;
		if (!element) {
			return;
		}

		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					setIsInViewport(true);
					observer.disconnect();
				}
			},
			{ rootMargin: "300px 0px" },
		);
		observer.observe(element);

		return () => {
			observer.disconnect();
		};
	}, []);

	useEffect(() => {
		if (previewAttachments.length === 0) {
			setPreviewUrls((current) => (current.length === 0 ? current : []));
			return;
		}

		if (!isInViewport) {
			return;
		}

		let disposed = false;
		void Promise.all(
			previewAttachments.map((attachment) =>
				props.plugin.getAttachmentPreviewUrl(props.preset, attachment),
			),
		).then((urls) => {
			if (!disposed) {
				const nextUrls = urls.filter((url): url is string =>
					Boolean(url),
				);
				setPreviewUrls((current) =>
					areStringArraysEqual(current, nextUrls)
						? current
						: nextUrls,
				);
			}
		});

		return () => {
			disposed = true;
		};
	}, [isInViewport, previewAttachments, props.plugin, props.preset]);

	useEffect(() => {
		setPreviewIndex(0);
	}, [props.card.recordId]);

	useEffect(() => {
		if (previewUrls.length === 0) {
			setPreviewIndex(0);
			return;
		}

		setPreviewIndex((current) =>
			getLoopedIndex(current, previewUrls.length),
		);
	}, [previewUrls]);

	const activePreviewUrl = previewUrls[previewIndex] ?? null;

	return (
		<article
			ref={cardRef}
			className={`cld-library-card is-layout-${props.layout}`}
		>
			<div className="cld-card-cover">
				{activePreviewUrl ? (
					<button
						type="button"
						className="cld-card-cover-button"
						onClick={() =>
							props.onPreview(
								previewUrls,
								previewIndex,
								props.card.title,
							)
						}
					>
						<img
							className="cld-card-cover-image"
							src={activePreviewUrl}
							alt={props.card.title}
							loading="lazy"
						/>
					</button>
				) : previewAttachment ? (
					<div className="cld-card-cover-fallback">
						<ImageIcon size={20} />
						<span>{previewAttachment.name}</span>
					</div>
				) : (
					<div className="cld-card-cover-fallback">
						<Shapes size={20} />
						<span>{props.card.title}</span>
					</div>
				)}
				{previewUrls.length > 1 ? (
					<>
						<button
							type="button"
							className="cld-card-cover-nav is-left"
							onClick={(event) => {
								event.stopPropagation();
								setPreviewIndex((current) =>
									getLoopedIndex(
										current - 1,
										previewUrls.length,
									),
								);
							}}
						>
							<ChevronLeft size={18} />
						</button>
						<button
							type="button"
							className="cld-card-cover-nav is-right"
							onClick={(event) => {
								event.stopPropagation();
								setPreviewIndex((current) =>
									getLoopedIndex(
										current + 1,
										previewUrls.length,
									),
								);
							}}
						>
							<ChevronRight size={18} />
						</button>
						<div className="cld-card-cover-pagination">
							{previewIndex + 1}/{previewUrls.length}
						</div>
					</>
				) : null}
			</div>
			<div className="cld-card-body">
				<header className="cld-card-header">
					<h3>{props.card.title}</h3>
					{authors.length > 0 ? (
						<div className="cld-card-authors">
							{authors.map((author) => (
								<span
									key={author}
									className="cld-card-author-tag"
								>
									{author}
								</span>
							))}
						</div>
					) : null}
					{renderUpdatedAt(props.card)}
				</header>

				<div className="cld-card-fields">
					{visibleFields.map((field) => {
						const displayValue = formatFieldValue(
							props.preset,
							field.key,
							field.value,
						);
						return (
							<div key={field.key} className="cld-card-field">
								<div className="cld-card-field-head">
									<span className="cld-card-field-key">
										{field.key}
									</span>
									<button
										type="button"
										className="cld-card-field-copy"
										title={LL.common.copy()}
										aria-label={LL.common.copy()}
										onClick={() =>
											void copyFieldText(displayValue)
										}
									>
										<Copy size={12} />
									</button>
								</div>
								<span className="cld-card-field-value">
									{renderFieldValueWithLinks(displayValue)}
								</span>
							</div>
						);
					})}
				</div>

				<div className="cld-card-attachments">
					{downloadableGroups.map((group) => (
						<section
							key={group.fieldName}
							className="cld-attachment-group"
						>
							<div className="cld-attachment-group-title">
								<span>{group.fieldName}</span>
								<em>
									{LL.view.attachmentCount({
										count: group.attachments.length,
									})}
								</em>
							</div>
							{group.attachments.map((attachment) => (
								<div
									key={attachment.file_token}
									className="cld-attachment-row"
								>
									<div className="cld-attachment-info">
										<strong>{attachment.name}</strong>
										<span>
											{formatFileSize(attachment.size)}
										</span>
									</div>
									<button
										type="button"
										className="cld-download-button"
										onClick={() =>
											props.onDownload(
												props.card.recordId,
												attachment,
											)
										}
									>
										<Download size={14} />
										<span>{LL.common.download()}</span>
									</button>
								</div>
							))}
						</section>
					))}
				</div>
			</div>
		</article>
	);
});

function getPreviewAttachments(card: FeishuLibraryCard) {
	const previewGroup = card.attachmentGroups.find((group) =>
		isPreviewGroup(card.libraryPreset, group),
	);
	if (previewGroup?.attachments.length) {
		return previewGroup.attachments.filter(isImageAttachment);
	}

	const imageAttachments = card.attachmentGroups.flatMap((group) =>
		group.attachments.filter(isImageAttachment),
	);
	if (imageAttachments.length > 0) {
		return imageAttachments;
	}

	return card.attachmentGroups[0]?.attachments[0]
		? [card.attachmentGroups[0].attachments[0]]
		: [];
}

function getLoopedIndex(index: number, total: number) {
	if (total <= 0) {
		return 0;
	}

	return ((index % total) + total) % total;
}

function areStringArraysEqual(left: string[], right: string[]) {
	if (left.length !== right.length) {
		return false;
	}

	return left.every((value, index) => value === right[index]);
}

function getVisibleFields(
	card: FeishuLibraryCard,
	preset: FeishuLibraryPreset,
) {
	const configuredKeys = getPresetConfig(preset).visibleFieldKeys;
	const configuredFields = configuredKeys
		.map((key) =>
			card.textFields.find(
				(field) =>
					normalizeFieldKey(field.key) === normalizeFieldKey(key),
			),
		)
		.filter((field): field is FeishuLibraryCard["textFields"][number] =>
			Boolean(field),
		);

	return configuredFields;
}

function getAuthorNames(card: FeishuLibraryCard) {
	const authorPattern =
		getPresetConfig(card.libraryPreset).authorFieldPattern ??
		DEFAULT_AUTHOR_FIELD_PATTERN;
	const authorField = card.textFields.find((field) =>
		authorPattern.test(field.key),
	);
	if (!authorField) {
		return [];
	}

	return authorField.value
		.split(/[、,，;/；|\s]+/)
		.map((name) => name.trim())
		.filter(Boolean);
}

function normalizeFieldKey(value: string) {
	return value.trim().toLowerCase();
}

function renderUpdatedAt(card: FeishuLibraryCard) {
	const updatedField = getPreferredDateField(card);
	if (!updatedField) {
		return null;
	}

	const timestamp = parseDateValue(updatedField.value);
	if (timestamp === null) {
		return null;
	}

	return (
		<div className="cld-card-updated-at">
			<Clock3 size={14} />
			<span>{formatDateTime(timestamp)}</span>
		</div>
	);
}

function getMasonryColumnCount(width: number) {
	if (width >= 1200) {
		return 4;
	}
	if (width >= 900) {
		return 3;
	}
	if (width >= 560) {
		return 2;
	}
	return 1;
}

function buildMasonryColumns<T>(items: T[], columnCount: number) {
	const safeCount = Math.max(1, columnCount);
	const columns = Array.from({ length: safeCount }, () => [] as T[]);

	items.forEach((item, index) => {
		columns[index % safeCount].push(item);
	});

	return columns;
}

function sortCards(cards: FeishuLibraryCard[], sortMode: CardSortMode) {
	return [...cards].sort((left, right) => {
		if (sortMode === "title-asc") {
			return left.title.localeCompare(right.title);
		}

		if (sortMode === "title-desc") {
			return right.title.localeCompare(left.title);
		}

		const leftTime = getCardSortTime(left);
		const rightTime = getCardSortTime(right);
		const delta = leftTime - rightTime;
		return sortMode === "updated-asc" ? delta : -delta;
	});
}

function getCardSortTime(card: FeishuLibraryCard) {
	const field = getPreferredDateField(card);
	const parsed = field ? parseDateValue(field.value) : null;
	return parsed ?? Number.MIN_SAFE_INTEGER;
}

function getDateFieldPattern(preset: FeishuLibraryPreset) {
	return (
		getPresetConfig(preset).dateFieldPattern ?? DEFAULT_DATE_FIELD_PATTERN
	);
}

function getPreferredDateField(card: FeishuLibraryCard) {
	const datePattern = getDateFieldPattern(card.libraryPreset);
	return (
		card.textFields.find((field) => datePattern.test(field.key)) ??
		card.textFields.find((field) => parseDateValue(field.value) !== null)
	);
}

function formatFieldValue(
	preset: FeishuLibraryPreset,
	fieldKey: string,
	value: string,
) {
	if (getDateFieldPattern(preset).test(fieldKey)) {
		const parsed = parseDateValue(value);
		if (parsed !== null) {
			return formatDateTime(parsed);
		}
	}

	return value;
}

function parseDateValue(value: string) {
	const normalized = value.trim();
	if (!normalized) {
		return null;
	}

	if (/^\d{10,13}$/.test(normalized)) {
		const numeric = Number(normalized);
		if (!Number.isFinite(numeric)) {
			return null;
		}

		return normalized.length === 10 ? numeric * 1000 : numeric;
	}

	const parsed = Date.parse(normalized.replace(/\(GMT[^)]*\)/i, ""));
	return Number.isNaN(parsed) ? null : parsed;
}

function formatDateTime(timestamp: number) {
	return new Intl.DateTimeFormat(undefined, {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(new Date(timestamp));
}

function isPreviewGroup(
	preset: FeishuLibraryPreset,
	group: FeishuLibraryCard["attachmentGroups"][number],
) {
	const previewPattern =
		getPresetConfig(preset).previewGroupPattern ??
		DEFAULT_PREVIEW_GROUP_PATTERN;
	return previewPattern.test(group.fieldName);
}

function isImageAttachment(attachment: FeishuAttachment) {
	return attachment.type?.startsWith("image/") ?? false;
}

const PRESET_ICON_COMPONENTS: Record<FeishuLibraryPresetIcon, LucideIcon> = {
	package: Package,
	shapes: Shapes,
	grid: Grid3X3,
};

function PresetIcon(props: { preset: FeishuLibraryPreset }) {
	const Icon =
		PRESET_ICON_COMPONENTS[getPresetConfig(props.preset).icon] ?? Grid3X3;
	return <Icon size={16} />;
}

function formatFileSize(size?: number) {
	if (!size || size <= 0) {
		return LL.common.unknownSize();
	}
	if (size < 1024) {
		return `${size} B`;
	}
	if (size < 1024 * 1024) {
		return `${(size / 1024).toFixed(1)} KB`;
	}
	return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function hasFeishuCredentials(plugin: CPlugin) {
	return Boolean(
		plugin.settings.feishu.appId.trim() &&
		plugin.settings.feishu.appSecret.trim(),
	);
}

/**
 * 判断缓存是否"陈旧"——超过 TTL 一倍以上视为陈旧（用于刷新按钮红点）。
 */
function isCacheStale(lastSyncedAt: number | null): boolean {
	if (!lastSyncedAt) {
		return true;
	}
	const ttlMinutes =
		// 通过 props 难以访问 settings，直接通过 lastSyncedAt 与 1 小时阈值比较
		// （TTL 默认 10 分钟，1 小时覆盖了大部分用户感知为"过期"的场景）
		60;
	return Date.now() - lastSyncedAt > ttlMinutes * 60_000;
}

function formatRelativeTime(timestamp: number): string {
	const deltaSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
	if (deltaSec < 60) {
		return LL.view.sync.justNow();
	}
	const minutes = Math.floor(deltaSec / 60);
	if (minutes < 60) {
		return LL.view.sync.minutesAgo({ count: minutes });
	}
	const hours = Math.floor(minutes / 60);
	if (hours < 24) {
		return LL.view.sync.hoursAgo({ count: hours });
	}
	const days = Math.floor(hours / 24);
	return LL.view.sync.daysAgo({ count: days });
}

function SyncStatusPill(props: { lastSyncedAt: number | null }) {
	if (!props.lastSyncedAt) {
		return null;
	}
	return (
		<div
			className="cld-meta-pill cld-meta-pill-sync"
			title={LL.view.actions.lastSynced({
				time: formatRelativeTime(props.lastSyncedAt),
			})}
		>
			<Clock3 size={14} />
			<span>{formatRelativeTime(props.lastSyncedAt)}</span>
		</div>
	);
}

/**
 * 比较两组卡片是否完全一致（基于 record id 与 file_token）。
 * 用于后台 delta 刷新命中后，决定是否需要触发 UI 重渲染。
 */
function areCardsEqualByRecord(
	left: FeishuLibraryCard[],
	right: FeishuLibraryCard[],
): boolean {
	// 插件侧按 records 引用复用卡片数组,未变化时两边是同一引用
	if (left === right) {
		return true;
	}
	if (left.length !== right.length) {
		return false;
	}
	for (let i = 0; i < left.length; i++) {
		const l = left[i];
		const r = right[i];
		if (
			l.recordId !== r.recordId ||
			l.title !== r.title ||
			l.attachmentGroups.length !== r.attachmentGroups.length
		) {
			return false;
		}
		for (let g = 0; g < l.attachmentGroups.length; g++) {
			const lg = l.attachmentGroups[g];
			const rg = r.attachmentGroups[g];
			if (
				lg.fieldName !== rg.fieldName ||
				lg.attachments.length !== rg.attachments.length
			) {
				return false;
			}
			for (let a = 0; a < lg.attachments.length; a++) {
				if (
					lg.attachments[a].file_token !==
						rg.attachments[a].file_token ||
					lg.attachments[a].name !== rg.attachments[a].name
				) {
					return false;
				}
			}
		}
	}
	return true;
}
