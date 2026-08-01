import { DownloadPathModal } from "@src/components/modals/DownloadPathModal";
import { DownloadProgressModal } from "@src/components/modals/DownloadProgressModal";
import { OverwriteModeModal } from "@src/components/modals/OverwriteModeModal";
import { LL } from "@src/i18n/i18n";
import { getPresetLabel } from "@src/i18n/preset";
import "@styles/styles";
import { Notice, Plugin, WorkspaceLeaf } from "obsidian";
import SettingsStore from "./settings/SettingsStore";
import { CLDSettingsTab } from "./settings/SettingsTab";
import {
	FeishuAttachment,
	FeishuLibraryCard,
	FeishuRecord,
	FeishuResolvedTarget,
} from "./types/feishu";
import {
	DownloadedFileState,
	FeishuLibraryPreset,
	getPresetConfig,
	IPluginSettings,
	listPresetEntries,
	OverwriteMode,
} from "./types/types";
import FeishuAuthService, { FeishuApiError } from "./utils/feishu/auth";
import {
	buildLibraryCards,
	fetchRecordTotal,
	findModifiedTimeFieldName,
	sanitizeRecordsForCache,
	searchAllRecords,
	searchRecordsModifiedAfter,
} from "./utils/feishu/bitable";
import { downloadAttachment } from "./utils/feishu/download";
import { resolveBitableTarget } from "./utils/feishu/wiki";
import { guessMimeType } from "./utils/guessMimeType";
import { Semaphore } from "./utils/semaphore";
import { getExistingBinaryFilePath, writeBinaryFile } from "./utils/vault";
import { LIBRARY_VIEW_TYPE, LibraryView } from "./views/LibraryView";

interface CachedRecords {
	records: FeishuRecord[];
	fetchedAt: number;
	maxLastModified: number;
}

interface CachedPreviewUrl {
	url: string;
	createdAt: number;
}

/** 旧版单文件缓存(v1),仅用于迁移读取 */
interface LegacyPersistedCache {
	version: 1;
	records: Partial<Record<FeishuLibraryPreset, CachedRecords>>;
}

/** v2:每个 preset 一个缓存文件,只在该库变化时重写 */
interface PersistedPresetCache {
	version: 2;
	cached: CachedRecords;
}

const LEGACY_CACHE_FILE_VERSION = 1;
const PRESET_CACHE_FILE_VERSION = 2;
const PERSIST_DEBOUNCE_MS = 2000;
/** 预览图网络下载的最大并发数 */
const PREVIEW_DOWNLOAD_CONCURRENCY = 4;
/** 磁盘预览缓存的总大小上限(超出后按 mtime 从旧到新淘汰) */
const PREVIEW_DISK_CACHE_MAX_BYTES = 50 * 1024 * 1024;

function isLegacyPersistedCache(
	value: unknown,
): value is LegacyPersistedCache {
	if (!value || typeof value !== "object") {
		return false;
	}
	const record = value as Record<string, unknown>;
	return (
		record.version === LEGACY_CACHE_FILE_VERSION &&
		typeof record.records === "object" &&
		record.records !== null
	);
}

function isPersistedPresetCache(
	value: unknown,
): value is PersistedPresetCache {
	if (!value || typeof value !== "object") {
		return false;
	}
	const record = value as Record<string, unknown>;
	if (record.version !== PRESET_CACHE_FILE_VERSION) {
		return false;
	}
	const cached = record.cached;
	return Boolean(
		cached &&
			typeof cached === "object" &&
			Array.isArray((cached as { records?: unknown }).records),
	);
}

function computeMaxLastModified(records: FeishuRecord[]): number {
	let max = 0;
	for (const record of records) {
		const ts = record.last_modified_time ?? record.created_time ?? 0;
		if (typeof ts === "number" && ts > max) {
			max = ts;
		}
	}
	// 飞书返回的是秒级时间戳，统一换算为毫秒
	return max > 0 && max < 1e12 ? max * 1000 : max;
}

/**
 * 收集 records 中所有附件的 file_token 到目标 Set。
 * 跳过非对象/数组类型的字段值，避免无谓的类型断言。
 */
function collectFileTokens(records: FeishuRecord[], target: Set<string>): void {
	for (const record of records) {
		for (const value of Object.values(record.fields ?? {})) {
			const candidates = Array.isArray(value) ? value : [value];
			for (const item of candidates) {
				if (
					item &&
					typeof item === "object" &&
					"file_token" in item &&
					typeof (item as { file_token: unknown }).file_token ===
						"string"
				) {
					target.add((item as { file_token: string }).file_token);
				}
			}
		}
	}
}

function isCacheFresh(
	cached: CachedRecords | undefined,
	ttlMinutes: number,
): boolean {
	if (!cached || cached.records.length === 0) {
		return false;
	}
	if (ttlMinutes <= 0) {
		return true;
	}
	return Date.now() - cached.fetchedAt < ttlMinutes * 60_000;
}

export default class CPlugin extends Plugin {
	readonly overwriteMode: OverwriteMode = "rename";
	settings!: IPluginSettings;
	readonly settingsStore = new SettingsStore(this);
	readonly authService = new FeishuAuthService();
	attachmentPreviewUrlCache = new Map<string, CachedPreviewUrl>();
	downloadedFiles: Record<string, DownloadedFileState> = {};
	libraryRecordsCache: Partial<Record<FeishuLibraryPreset, CachedRecords>> =
		{};
	private cachePersistTimer?: number;
	/** 待落盘的 preset 集合:只有变化过的库才会被重写到磁盘 */
	private readonly dirtyCachePresets = new Set<FeishuLibraryPreset>();
	private readonly previewDownloadSemaphore = new Semaphore(
		PREVIEW_DOWNLOAD_CONCURRENCY,
	);
	/** 同一 file_token 的并发预览请求去重 */
	private readonly pendingPreviewUrls = new Map<
		string,
		Promise<string | null>
	>();
	/** wiki get_node 结果缓存(appToken 按 wikiUrl 记忆)与在途去重 */
	private readonly resolvedTargetCache = new Map<
		string,
		FeishuResolvedTarget
	>();
	private readonly pendingTargetResolves = new Map<
		string,
		Promise<FeishuResolvedTarget>
	>();
	/** 每张表的「修改时间」字段名缓存,null 表示该表没有此类字段 */
	private readonly modifiedTimeFieldCache = new Map<string, string | null>();
	/** buildLibraryCards 的引用相等缓存:records 未变时复用上次的卡片数组 */
	private readonly libraryCardsCache = new Map<
		FeishuLibraryPreset,
		{ records: FeishuRecord[]; cards: FeishuLibraryCard[] }
	>();

	private get cacheFilePath(): string {
		return `${this.manifest.dir ?? "."}/cache.json`;
	}

	private presetCacheFilePath(preset: FeishuLibraryPreset): string {
		return `${this.manifest.dir ?? "."}/cache-${preset}.json`;
	}

	private get previewCacheDir(): string {
		return `${this.manifest.dir ?? "."}/previews`;
	}

	private previewFilePath(fileToken: string): string {
		// file_token 为字母数字短串,可直接作为文件名
		return `${this.previewCacheDir}/${fileToken}`;
	}

	async onload() {
		await this.settingsStore.loadSettings();
		await this.loadPersistedCache();
		void this.prunePreviewDiskCache();

		this.registerLeafViews();

		this.addSettingTab(new CLDSettingsTab(this));

		this.registerCommands();
		this.registerRibbonCommands();
	}

	onunload() {
		for (const entry of this.attachmentPreviewUrlCache.values()) {
			URL.revokeObjectURL(entry.url);
		}
		this.attachmentPreviewUrlCache.clear();
		this.authService.clear();
		// 卸载时立即把内存里的 records 缓存落盘（取消未触发的防抖并直接写入）
		if (this.cachePersistTimer !== undefined) {
			window.clearTimeout(this.cachePersistTimer);
			this.cachePersistTimer = undefined;
		}
		void this.persistCacheNow();
		console.info("[components-lib-downloader] Plugin unloaded");
	}

	/**
	 * 从插件配置目录加载持久化缓存(v2:每个 preset 一个 cache-<preset>.json)。
	 * 文件缺失或格式不符时静默跳过,不影响插件启动;
	 * 随后尝试迁移旧版单文件 cache.json。
	 */
	private async loadPersistedCache() {
		const adapter = this.app.vault.adapter;
		for (const [preset] of listPresetEntries()) {
			try {
				const path = this.presetCacheFilePath(preset);
				if (!(await adapter.exists(path))) {
					continue;
				}
				const parsed: unknown = JSON.parse(await adapter.read(path));
				if (!isPersistedPresetCache(parsed)) {
					console.warn(
						"[components-lib-downloader] Discarded preset cache: schema mismatch",
						{ preset },
					);
					continue;
				}
				this.libraryRecordsCache[preset] = parsed.cached;
			} catch (error) {
				console.warn(
					"[components-lib-downloader] Failed to load preset cache",
					{ preset, error },
				);
			}
		}

		await this.migrateLegacyCache();

		console.info(
			"[components-lib-downloader] Loaded persisted records cache",
			{
				presets: Object.keys(this.libraryRecordsCache),
			},
		);
	}

	/**
	 * 旧版单文件 cache.json → v2 分文件迁移。
	 * 迁移时按新规则裁剪一遍旧 records,完成后删除旧文件。
	 */
	private async migrateLegacyCache() {
		try {
			const adapter = this.app.vault.adapter;
			const path = this.cacheFilePath;
			if (!(await adapter.exists(path))) {
				return;
			}
			const parsed: unknown = JSON.parse(await adapter.read(path));
			if (isLegacyPersistedCache(parsed)) {
				for (const [preset] of listPresetEntries()) {
					const cached = parsed.records[preset];
					if (!cached || this.libraryRecordsCache[preset]) {
						continue;
					}
					this.libraryRecordsCache[preset] = {
						...cached,
						records: sanitizeRecordsForCache(cached.records),
					};
					this.dirtyCachePresets.add(preset);
				}
				if (this.dirtyCachePresets.size > 0) {
					this.schedulePersistCache();
				}
			}
			await adapter.remove(path);
			console.info(
				"[components-lib-downloader] Migrated legacy cache.json to per-preset files",
			);
		} catch (error) {
			console.warn(
				"[components-lib-downloader] Legacy cache migration failed",
				error,
			);
		}
	}

	/** 标记某个 preset 的缓存已变化,并安排防抖落盘 */
	private markCacheDirty(preset: FeishuLibraryPreset) {
		this.dirtyCachePresets.add(preset);
		this.schedulePersistCache();
	}

	/**
	 * 防抖落盘：避免短时间内多次 cache 变更（例如连续切库）触发多次磁盘写入。
	 */
	private schedulePersistCache() {
		if (this.cachePersistTimer !== undefined) {
			window.clearTimeout(this.cachePersistTimer);
		}
		this.cachePersistTimer = window.setTimeout(() => {
			this.cachePersistTimer = undefined;
			void this.persistCacheNow();
		}, PERSIST_DEBOUNCE_MS);
	}

	/**
	 * 只把标脏的 preset 写入各自的 cache-<preset>.json;
	 * 写失败的 preset 重新标脏,等待下次防抖机会重试。
	 */
	private async persistCacheNow() {
		const presets = Array.from(this.dirtyCachePresets);
		this.dirtyCachePresets.clear();

		for (const preset of presets) {
			const cached = this.libraryRecordsCache[preset];
			if (!cached) {
				continue;
			}
			try {
				const payload: PersistedPresetCache = {
					version: PRESET_CACHE_FILE_VERSION,
					cached,
				};
				await this.app.vault.adapter.write(
					this.presetCacheFilePath(preset),
					JSON.stringify(payload),
				);
			} catch (error) {
				console.warn(
					"[components-lib-downloader] Failed to persist records cache",
					{ preset, error },
				);
				this.dirtyCachePresets.add(preset);
			}
		}
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	get defaultLibraryPreset(): FeishuLibraryPreset {
		return this.settings.feishu.defaultLibraryPreset;
	}

	getDownloadPath(preset: FeishuLibraryPreset, fileName?: string) {
		const secondary = getPresetConfig(preset).secondaryDownload;
		if (secondary && fileName) {
			const normalizedName = fileName.trim().toLowerCase();
			if (
				secondary.extensions.some((extension) =>
					normalizedName.endsWith(extension),
				)
			) {
				return this.settings.feishu.downloadPaths[secondary.pathKey];
			}
		}

		return this.settings.feishu.downloadPaths[preset];
	}

	getDownloadPathDisplay(preset: FeishuLibraryPreset) {
		const paths = this.settings.feishu.downloadPaths;
		const secondary = getPresetConfig(preset).secondaryDownload;
		if (!secondary) {
			return paths[preset];
		}

		return `${paths[preset]} | ${paths[secondary.pathKey]}`;
	}

	async updateDownloadPath(preset: FeishuLibraryPreset, nextPath: string) {
		await this.settingsStore.updateSettingByPath(
			`feishu.downloadPaths.${preset}`,
			nextPath,
		);
	}

	async promptDownloadPathUpdate(preset: FeishuLibraryPreset) {
		const label = getPresetLabel(preset);
		const secondary = getPresetConfig(preset).secondaryDownload;
		const updated = await new DownloadPathModal({
			plugin: this,
			preset,
			initialPath: this.getPrimaryDownloadPath(preset),
			secondaryPath: secondary
				? this.settings.feishu.downloadPaths[secondary.pathKey]
				: undefined,
			onSubmit: async ({ primaryPath, secondaryPath }) => {
				await this.updateDownloadPath(preset, primaryPath);
				if (secondary && secondaryPath) {
					await this.settingsStore.updateSettingByPath(
						`feishu.downloadPaths.${secondary.pathKey}`,
						secondaryPath,
					);
				}
				new Notice(LL.plugin.notices.downloadPathUpdated({ label }));
			},
		}).openAndWait();

		return updated;
	}

	private registerLeafViews() {
		try {
			this.registerView(LIBRARY_VIEW_TYPE, (leaf) => {
				return new LibraryView(leaf, this);
			});
		} catch (e) {
			throw new Error(
				LL.plugin.errors.registerLibraryView({ message: String(e) }),
			);
		}
	}

	private registerCommands() {
		this.addCommand({
			id: "feishu-open-library-view",
			name: LL.plugin.commands.openView(),
			callback: async () => {
				await this.openPluginView(LIBRARY_VIEW_TYPE);
			},
		});

		this.addCommand({
			id: "feishu-test-connection",
			name: LL.plugin.commands.testConnection(),
			callback: () => {
				void this.testConnection();
			},
		});

		this.addCommand({
			id: "feishu-refresh-default-library",
			name: LL.plugin.commands.refreshDefaultLibrary(),
			callback: () => {
				void this.refreshDefaultLibrary();
			},
		});
	}

	private registerRibbonCommands() {
		this.addRibbonIcon("library", LL.plugin.ribbon.openView(), async () => {
			await this.openPluginView(LIBRARY_VIEW_TYPE);
		});
	}

	/**
	 * 解析某个 preset 的请求上下文。
	 * wiki get_node 的结果按 wikiUrl 缓存并对并发调用去重——
	 * 预览图批量加载时不再为每张图重复请求一次 get_node。
	 */
	private async resolveFeishuContext(preset: FeishuLibraryPreset) {
		const presetConfig = getPresetConfig(preset);
		const tenantAccessToken = await this.authService.getTenantAccessToken(
			this.settings,
		);
		const cached = this.resolvedTargetCache.get(presetConfig.wikiUrl);
		const resolved =
			cached ??
			(await this.resolveTargetDeduped(
				presetConfig.wikiUrl,
				tenantAccessToken,
			));

		const tableId = resolved.tableId;
		if (!tableId) {
			throw new FeishuApiError(LL.plugin.errors.cannotParseTableId());
		}

		return {
			tenantAccessToken,
			appToken: resolved.appToken,
			tableId,
			viewId: resolved.viewId,
			resolvedFromCache: cached !== undefined,
		};
	}

	private resolveTargetDeduped(
		wikiUrl: string,
		tenantAccessToken: string,
	): Promise<FeishuResolvedTarget> {
		let pending = this.pendingTargetResolves.get(wikiUrl);
		if (!pending) {
			pending = resolveBitableTarget(wikiUrl, tenantAccessToken)
				.then((resolved) => {
					this.resolvedTargetCache.set(wikiUrl, resolved);
					return resolved;
				})
				.finally(() => {
					this.pendingTargetResolves.delete(wikiUrl);
				});
			this.pendingTargetResolves.set(wikiUrl, pending);
		}
		return pending;
	}

	private invalidateResolvedTarget(preset: FeishuLibraryPreset) {
		this.resolvedTargetCache.delete(getPresetConfig(preset).wikiUrl);
	}

	/**
	 * 拉取 records(结果已按缓存需要裁剪);若首次尝试用的是缓存的 appToken
	 * 且失败,强制重新 resolve 后重试一次,避免缓存失效导致持续报错。
	 */
	private async searchRecordsWithTargetRetry(
		preset: FeishuLibraryPreset,
	): Promise<FeishuRecord[]> {
		const context = await this.resolveFeishuContext(preset);
		try {
			return sanitizeRecordsForCache(
				await searchAllRecords(
					context.tenantAccessToken,
					context.appToken,
					context.tableId,
					context.viewId,
				),
			);
		} catch (error) {
			if (
				!(error instanceof FeishuApiError) ||
				!context.resolvedFromCache
			) {
				throw error;
			}
			this.invalidateResolvedTarget(preset);
			const fresh = await this.resolveFeishuContext(preset);
			return sanitizeRecordsForCache(
				await searchAllRecords(
					fresh.tenantAccessToken,
					fresh.appToken,
					fresh.tableId,
					fresh.viewId,
				),
			);
		}
	}

	async activateLibraryView() {
		let leaf: WorkspaceLeaf | null =
			this.app.workspace.getLeavesOfType(LIBRARY_VIEW_TYPE)[0] ?? null;
		if (!leaf) {
			leaf = this.app.workspace.getRightLeaf(false);
			await leaf?.setViewState({ type: LIBRARY_VIEW_TYPE, active: true });
		}
		if (leaf) {
			this.app.workspace.revealLeaf(leaf);
		}
	}

	private async testConnection() {
		try {
			const preset = this.defaultLibraryPreset;
			const records = await this.searchRecordsWithTargetRetry(preset);
			console.info(
				"[components-lib-downloader] Connection test success",
				{
					preset,
					count: records.length,
				},
			);
			new Notice(
				LL.plugin.notices.connectionSuccess({ count: records.length }),
			);
		} catch (error) {
			this.handleError(error);
		}
	}

	async refreshDefaultLibrary() {
		await this.loadLibraryCards(this.defaultLibraryPreset, true);
		new Notice(LL.plugin.notices.defaultLibraryRefreshed());
	}

	/**
	 * 拉取某个 preset 的库卡片。
	 *
	 * - `forceRefresh=true` 时无条件全量拉取(用户手动刷新)。
	 * - 命中 TTL 内的缓存时直接返回(含 TTL=0 时永久命中)。
	 * - 缓存超出 TTL 时,优先走增量探测(tryIncrementalRefresh):
	 *   只拉「修改时间 > 本地水位」的记录 + 一次总数探测,流量远小于全量;
	 *   增量不可用(无修改时间字段/有视图/检测到删除/请求失败)时
	 *   回退全量拉取并比较 `maxLastModified`:
	 *   - 与本地一致 → 仅刷新 `fetchedAt`,沿用旧的 records(避免无谓的 UI 重渲染)
	 *   - 不一致 → 用新数据替换缓存
	 *
	 * `options.silentDelta=true` 时即使触发了更新也不会抛错,便于后台软刷新。
	 */
	async loadLibraryCards(
		preset: FeishuLibraryPreset,
		forceRefresh = false,
		options: { silentDelta?: boolean } = {},
	): Promise<FeishuLibraryCard[]> {
		const ttlMinutes = this.settings.feishu.refresh.cacheTtlMinutes;
		const cached = this.libraryRecordsCache[preset];

		if (
			!forceRefresh &&
			isCacheFresh(cached, ttlMinutes) &&
			cached !== undefined
		) {
			return this.getOrBuildLibraryCards(preset, cached.records);
		}

		if (!forceRefresh && cached && cached.records.length > 0) {
			const incremental = await this.tryIncrementalRefresh(
				preset,
				cached,
				options,
			);
			if (incremental) {
				return incremental;
			}
		}

		const records = await this.searchRecordsWithTargetRetry(preset);
		const maxLastModified = computeMaxLastModified(records);

		// delta 检测：内容未变化时仅续期，避免触发不必要的 UI 更新
		if (
			!forceRefresh &&
			cached &&
			cached.records.length === records.length &&
			cached.maxLastModified === maxLastModified
		) {
			this.libraryRecordsCache[preset] = {
				records: cached.records,
				fetchedAt: Date.now(),
				maxLastModified,
			};
			this.markCacheDirty(preset);
			console.debug(
				"[components-lib-downloader] Delta check: no changes, renew fetchedAt only",
				{ preset },
			);
			return this.getOrBuildLibraryCards(preset, cached.records);
		}

		this.libraryRecordsCache[preset] = {
			records,
			fetchedAt: Date.now(),
			maxLastModified,
		};
		// 内容已变化：清掉该 preset 下不再存在的预览图 blob
		this.invalidatePreviewCache(preset);
		this.markCacheDirty(preset);
		if (options.silentDelta) {
			try {
				this.notifyLibraryCacheUpdated(preset);
			} catch (error) {
				console.warn(
					"[components-lib-downloader] Silent delta notify failed",
					error,
				);
			}
		}
		return this.getOrBuildLibraryCards(preset, records);
	}

	/**
	 * 增量刷新探测:基于表的「修改时间」字段只拉取本地水位之后的变更,
	 * 配合一次 page_size=1 的总数探测检测删除。
	 *
	 * 返回 null 表示增量不可用,调用方应回退全量拉取。不可用的情形:
	 * - preset 使用了视图(filter 与视图语义不可靠地叠加);
	 * - 本地没有可靠的时间水位(旧版本缓存 maxLastModified 为 0);
	 * - 表内没有「修改时间」类型字段;
	 * - 探测到删除(增量结果无法得知被删了哪些记录);
	 * - 任何请求失败(增量只是优化,失败静默回退)。
	 *
	 * 已知边界:若「修改时间」字段被配置为只跟踪部分列,对未跟踪列的编辑
	 * 不会被增量探测发现,需等用户手动刷新(forceRefresh 全量)兜底。
	 */
	private async tryIncrementalRefresh(
		preset: FeishuLibraryPreset,
		cached: CachedRecords,
		options: { silentDelta?: boolean },
	): Promise<FeishuLibraryCard[] | null> {
		try {
			const context = await this.resolveFeishuContext(preset);
			if (context.viewId) {
				return null;
			}
			if (!(cached.maxLastModified > 0)) {
				return null;
			}

			const fieldName = await this.getModifiedTimeFieldName(context);
			if (!fieldName) {
				return null;
			}

			const changed = sanitizeRecordsForCache(
				await searchRecordsModifiedAfter(
					context.tenantAccessToken,
					context.appToken,
					context.tableId,
					fieldName,
					cached.maxLastModified,
				),
			);
			const total = await fetchRecordTotal(
				context.tenantAccessToken,
				context.appToken,
				context.tableId,
			);

			const cachedIds = new Set<string>(
				cached.records.map((record) => record.record_id),
			);
			const newRecords = changed.filter(
				(record) => !cachedIds.has(record.record_id),
			);
			const deletedCount =
				cached.records.length + newRecords.length - total;
			if (deletedCount !== 0) {
				// 有删除或数据不一致,增量结果不完整,交给全量兜底
				return null;
			}

			if (changed.length === 0) {
				// 无任何变化:仅续期,不触碰 records 引用
				this.libraryRecordsCache[preset] = {
					records: cached.records,
					fetchedAt: Date.now(),
					maxLastModified: cached.maxLastModified,
				};
				this.markCacheDirty(preset);
				console.debug(
					"[components-lib-downloader] Incremental check: no changes",
					{ preset },
				);
				return this.getOrBuildLibraryCards(preset, cached.records);
			}

			const changedById = new Map<string, FeishuRecord>(
				changed.map((record) => [record.record_id, record]),
			);
			const merged = cached.records
				.map((record) => changedById.get(record.record_id) ?? record)
				.concat(newRecords);
			const maxLastModified = Math.max(
				cached.maxLastModified,
				computeMaxLastModified(changed),
			);

			this.libraryRecordsCache[preset] = {
				records: merged,
				fetchedAt: Date.now(),
				maxLastModified,
			};
			this.invalidatePreviewCache(preset);
			this.markCacheDirty(preset);
			if (options.silentDelta) {
				try {
					this.notifyLibraryCacheUpdated(preset);
				} catch (error) {
					console.warn(
						"[components-lib-downloader] Silent delta notify failed",
						error,
					);
				}
			}
			console.info(
				"[components-lib-downloader] Incremental refresh applied",
				{
					preset,
					changed: changed.length,
					added: newRecords.length,
				},
			);
			return this.getOrBuildLibraryCards(preset, merged);
		} catch (error) {
			console.warn(
				"[components-lib-downloader] Incremental refresh failed, falling back to full fetch",
				{ preset, error },
			);
			return null;
		}
	}

	/**
	 * 查找并缓存某张表的「修改时间」字段名。
	 * 查询成功(含"没有该字段"的 null 结果)会被缓存;请求失败不缓存,下次重试。
	 */
	private async getModifiedTimeFieldName(context: {
		tenantAccessToken: string;
		appToken: string;
		tableId: string;
	}): Promise<string | null> {
		const cacheKey = `${context.appToken}/${context.tableId}`;
		const cachedName = this.modifiedTimeFieldCache.get(cacheKey);
		if (cachedName !== undefined) {
			return cachedName;
		}

		const fieldName = await findModifiedTimeFieldName(
			context.tenantAccessToken,
			context.appToken,
			context.tableId,
		);
		this.modifiedTimeFieldCache.set(cacheKey, fieldName);
		return fieldName;
	}

	/**
	 * 返回某个 preset 缓存的"上次同步时间"（毫秒时间戳），用于 UI 展示陈旧度。
	 * 没有缓存时返回 null。
	 */
	getLibraryCachedAt(preset: FeishuLibraryPreset): number | null {
		const cached = this.libraryRecordsCache[preset];
		return cached && cached.records.length > 0 ? cached.fetchedAt : null;
	}

	/**
	 * 按 records 数组的引用相等复用卡片构建结果。
	 * 缓存续期路径(TTL 命中、delta 无变化)会原样保留 records 引用,
	 * 此时直接返回上次的卡片数组,免去重复的 map/正则计算;
	 * records 被替换(全量刷新/增量合并)后引用变化,自动重建。
	 * 返回的数组引用同样稳定,上层可用 === 做快速相等判断。
	 */
	private getOrBuildLibraryCards(
		preset: FeishuLibraryPreset,
		records: FeishuRecord[],
	): FeishuLibraryCard[] {
		const cached = this.libraryCardsCache.get(preset);
		if (cached && cached.records === records) {
			return cached.cards;
		}
		const cards = buildLibraryCards(preset, records);
		this.libraryCardsCache.set(preset, { records, cards });
		return cards;
	}

	/**
	 * 同步地从内存缓存构建卡片，**不触发任何网络请求**。
	 * 用于视图（重新）打开时立即渲染，避免每次重开都看到 loading 骨架。
	 * 没有缓存时返回 null。
	 */
	getCachedLibraryCards(
		preset: FeishuLibraryPreset,
	): FeishuLibraryCard[] | null {
		const cached = this.libraryRecordsCache[preset];
		if (!cached || cached.records.length === 0) {
			return null;
		}
		return this.getOrBuildLibraryCards(preset, cached.records);
	}

	private readonly libraryCacheListeners = new Set<
		(preset: FeishuLibraryPreset) => void
	>();

	onLibraryCacheUpdated(
		listener: (preset: FeishuLibraryPreset) => void,
	): () => void {
		this.libraryCacheListeners.add(listener);
		return () => {
			this.libraryCacheListeners.delete(listener);
		};
	}

	private notifyLibraryCacheUpdated(preset: FeishuLibraryPreset) {
		for (const listener of this.libraryCacheListeners) {
			listener(preset);
		}
	}

	/**
	 * 失效预览图缓存。
	 *
	 * - 不传 preset：清空全部。
	 * - 传入 preset：仅清掉"没有任何已缓存 preset 再引用"的孤儿 blob。
	 *   注意：不能只看当前 preset 的 file_token，否则切到 B 库时会把
	 *   A 库（仍在缓存里）的预览图全部 revoke 掉，导致切回 A 时重新下载。
	 */
	invalidatePreviewCache(preset?: FeishuLibraryPreset) {
		if (!preset) {
			for (const entry of this.attachmentPreviewUrlCache.values()) {
				URL.revokeObjectURL(entry.url);
			}
			this.attachmentPreviewUrlCache.clear();
			return;
		}

		// 计算所有已缓存 preset 的 file_token 并集，避免误删其他库的预览图
		const validTokens = new Set<string>();
		for (const cached of Object.values(this.libraryRecordsCache)) {
			if (!cached) {
				continue;
			}
			collectFileTokens(cached.records, validTokens);
		}

		for (const [token, entry] of this.attachmentPreviewUrlCache) {
			if (!validTokens.has(token)) {
				URL.revokeObjectURL(entry.url);
				this.attachmentPreviewUrlCache.delete(token);
			}
		}

		// 磁盘上的孤儿预览文件同样清理(异步执行,不阻塞刷新流程)
		void this.removeOrphanPreviewFiles(validTokens);
	}

	async downloadLibraryAttachment(
		preset: FeishuLibraryPreset,
		recordId: string,
		attachment: FeishuAttachment,
	) {
		const progressModal = new DownloadProgressModal(this, attachment.name);
		progressModal.open();
		try {
			progressModal.update(
				10,
				LL.modals.downloadProgress.checkingTarget(),
			);
			const folder = this.getDownloadPath(preset, attachment.name);
			const existingPath = getExistingBinaryFilePath(
				this.app,
				folder,
				attachment.name,
			);
			let overwriteMode = this.overwriteMode;
			if (existingPath) {
				progressModal.update(
					20,
					LL.modals.downloadProgress.waitingConflictChoice(),
				);
				const selectedMode = await new OverwriteModeModal(
					this,
					attachment.name,
					existingPath,
				).choose();
				if (!selectedMode) {
					progressModal.close();
					return;
				}
				overwriteMode = selectedMode;
				if (overwriteMode === "skip") {
					progressModal.update(
						100,
						LL.modals.downloadProgress.skippedConflict(),
					);
					new Notice(
						LL.plugin.notices.skippedFile({
							name: attachment.name,
						}),
					);
					progressModal.close();
					return;
				}
			}

			progressModal.update(
				35,
				LL.modals.downloadProgress.fetchingAccessToken(),
			);
			const { tenantAccessToken } =
				await this.resolveFeishuContext(preset);
			progressModal.update(
				60,
				LL.modals.downloadProgress.downloadingContent(),
			);
			const binary = await downloadAttachment(
				tenantAccessToken,
				attachment,
			);
			progressModal.update(85, LL.modals.downloadProgress.writingVault());
			const targetPath = await writeBinaryFile(
				this.app,
				folder,
				attachment.name,
				binary,
				overwriteMode,
			);
			await this.persistDownloadedFile(
				preset,
				recordId,
				attachment,
				targetPath,
			);
			console.info(
				"[components-lib-downloader] Attachment saved to vault",
				{
					preset,
					recordId,
					targetPath,
				},
			);
			progressModal.update(100, LL.modals.downloadProgress.completed());
			new Notice(
				LL.plugin.notices.downloadedFile({ name: attachment.name }),
			);
		} catch (error) {
			progressModal.close();
			this.handleError(error);
			return;
		}
		window.setTimeout(() => progressModal.close(), 300);
	}

	private getPrimaryDownloadPath(preset: FeishuLibraryPreset) {
		return this.settings.feishu.downloadPaths[preset];
	}

	/**
	 * 获取附件预览图的 blob URL。
	 *
	 * 加载顺序:内存 blob 缓存 → 磁盘缓存(previews/<file_token>)→ 网络下载。
	 * - 同一 file_token 的并发请求去重,只发一次;
	 * - 网络下载经全局信号量限流,避免打开视图瞬间的大量并发请求;
	 * - 下载成功后落盘,重启后可直接从磁盘恢复,不再重新下载;
	 * - 内存 TTL 过期时先取新图,成功后才替换并回收旧 blob,展示中的图片不会闪断。
	 *
	 * 磁盘副本不受 previewCacheTtlMinutes 约束:飞书 bitable 附件被替换时
	 * file_token 会变化,旧 token 的磁盘文件由 records delta 触发的
	 * removeOrphanPreviewFiles 清理,TTL 只负责内存 blob 的重建节奏。
	 */
	async getAttachmentPreviewUrl(
		preset: FeishuLibraryPreset,
		attachment: FeishuAttachment,
	): Promise<string | null> {
		const cached = this.attachmentPreviewUrlCache.get(
			attachment.file_token,
		);
		if (cached && this.isPreviewFresh(cached.createdAt)) {
			return cached.url;
		}

		const pending = this.pendingPreviewUrls.get(attachment.file_token);
		if (pending) {
			return pending;
		}

		const request = this.buildAttachmentPreviewUrl(
			preset,
			attachment,
			cached,
		).finally(() => {
			this.pendingPreviewUrls.delete(attachment.file_token);
		});
		this.pendingPreviewUrls.set(attachment.file_token, request);
		return request;
	}

	private isPreviewFresh(createdAt: number): boolean {
		const ttlMinutes = this.settings.feishu.refresh.previewCacheTtlMinutes;
		return ttlMinutes <= 0 || Date.now() - createdAt < ttlMinutes * 60_000;
	}

	private async buildAttachmentPreviewUrl(
		preset: FeishuLibraryPreset,
		attachment: FeishuAttachment,
		staleEntry: CachedPreviewUrl | undefined,
	): Promise<string | null> {
		const binary =
			(await this.readPreviewFromDisk(attachment.file_token)) ??
			(await this.downloadPreviewBinary(preset, attachment));
		if (!binary) {
			// 拿不到新图时退回旧图(若有),避免已展示的封面消失
			return staleEntry?.url ?? null;
		}

		const blob = new Blob([Uint8Array.from(binary)], {
			type: attachment.type || guessMimeType(attachment.name),
		});
		const objectUrl = URL.createObjectURL(blob);
		if (staleEntry) {
			URL.revokeObjectURL(staleEntry.url);
		}
		this.attachmentPreviewUrlCache.set(attachment.file_token, {
			url: objectUrl,
			createdAt: Date.now(),
		});
		return objectUrl;
	}

	private async readPreviewFromDisk(
		fileToken: string,
	): Promise<Uint8Array | null> {
		try {
			const adapter = this.app.vault.adapter;
			const path = this.previewFilePath(fileToken);
			const stat = await adapter.stat(path);
			if (stat?.type !== "file") {
				return null;
			}
			return new Uint8Array(await adapter.readBinary(path));
		} catch (error) {
			console.warn(
				"[components-lib-downloader] Failed to read preview from disk",
				{ fileToken, error },
			);
			return null;
		}
	}

	private async downloadPreviewBinary(
		preset: FeishuLibraryPreset,
		attachment: FeishuAttachment,
	): Promise<Uint8Array | null> {
		try {
			return await this.previewDownloadSemaphore.run(async () => {
				const { tenantAccessToken } =
					await this.resolveFeishuContext(preset);
				const binary = await downloadAttachment(
					tenantAccessToken,
					attachment,
				);
				await this.writePreviewToDisk(attachment.file_token, binary);
				return binary;
			});
		} catch (error) {
			console.error(
				"[components-lib-downloader] Failed to build preview url",
				{ preset, attachment, error },
			);
			return null;
		}
	}

	private async writePreviewToDisk(fileToken: string, binary: Uint8Array) {
		try {
			const adapter = this.app.vault.adapter;
			if (!(await adapter.exists(this.previewCacheDir))) {
				await adapter.mkdir(this.previewCacheDir);
			}
			const buffer = binary.buffer.slice(
				binary.byteOffset,
				binary.byteOffset + binary.byteLength,
			) as ArrayBuffer;
			await adapter.writeBinary(this.previewFilePath(fileToken), buffer);
		} catch (error) {
			// 写盘失败只影响下次启动的加载速度,不影响本次展示
			console.warn(
				"[components-lib-downloader] Failed to persist preview to disk",
				{ fileToken, error },
			);
		}
	}

	/**
	 * 启动时按总大小上限清理磁盘预览缓存(按 mtime 从旧到新淘汰)。
	 */
	private async prunePreviewDiskCache() {
		try {
			const adapter = this.app.vault.adapter;
			if (!(await adapter.exists(this.previewCacheDir))) {
				return;
			}
			const listing = await adapter.list(this.previewCacheDir);
			const entries: Array<{
				path: string;
				mtime: number;
				size: number;
			}> = [];
			for (const filePath of listing.files) {
				const stat = await adapter.stat(filePath);
				if (stat?.type === "file") {
					entries.push({
						path: filePath,
						mtime: stat.mtime,
						size: stat.size,
					});
				}
			}

			let totalBytes = entries.reduce((sum, item) => sum + item.size, 0);
			if (totalBytes <= PREVIEW_DISK_CACHE_MAX_BYTES) {
				return;
			}

			entries.sort((left, right) => left.mtime - right.mtime);
			for (const entry of entries) {
				if (totalBytes <= PREVIEW_DISK_CACHE_MAX_BYTES) {
					break;
				}
				await adapter.remove(entry.path);
				totalBytes -= entry.size;
			}
			console.info(
				"[components-lib-downloader] Pruned preview disk cache",
				{ totalBytes },
			);
		} catch (error) {
			console.warn(
				"[components-lib-downloader] Failed to prune preview disk cache",
				error,
			);
		}
	}

	/**
	 * 删除所有已缓存 preset 都不再引用的磁盘预览文件。
	 */
	private async removeOrphanPreviewFiles(validTokens: Set<string>) {
		try {
			const adapter = this.app.vault.adapter;
			if (!(await adapter.exists(this.previewCacheDir))) {
				return;
			}
			const listing = await adapter.list(this.previewCacheDir);
			for (const filePath of listing.files) {
				const token = filePath.split("/").pop() ?? "";
				if (token && !validTokens.has(token)) {
					await adapter.remove(filePath);
				}
			}
		} catch (error) {
			console.warn(
				"[components-lib-downloader] Failed to clean orphan previews",
				error,
			);
		}
	}

	private buildDownloadedFileState(
		preset: FeishuLibraryPreset,
		record: FeishuRecord,
		attachment: FeishuAttachment,
		targetPath: string,
	) {
		return {
			libraryPreset: preset,
			recordId: record.record_id,
			fileToken: attachment.file_token,
			fileName: attachment.name,
			targetPath,
			downloadedAt: new Date().toISOString(),
		};
	}

	private async persistDownloadedFile(
		preset: FeishuLibraryPreset,
		recordId: string,
		attachment: FeishuAttachment,
		targetPath: string,
	) {
		const cached = this.libraryRecordsCache[preset];
		const record = cached?.records.find(
			(item) => item.record_id === recordId,
		);
		if (!record) {
			return;
		}

		this.downloadedFiles[attachment.file_token] =
			this.buildDownloadedFileState(
				preset,
				record,
				attachment,
				targetPath,
			);
	}

	private handleError(error: unknown) {
		const message =
			error instanceof Error ? error.message : LL.common.unknownError();
		console.error("[components-lib-downloader]", message, error);
		new Notice(message);
	}

	public async openPluginView(viewType: string) {
		// 检查是否已经有打开的视图
		const existingLeaves = this.app.workspace.getLeavesOfType(viewType);

		if (existingLeaves.length > 0) {
			// 如果存在，则激活第一个视图
			this.app.workspace.revealLeaf(existingLeaves[0]);
		} else {
			// 如果不存在，则创建新的视图
			const leaf = this.app.workspace.getLeaf("tab");
			await leaf.setViewState({
				type: viewType,
				active: true,
			});

			this.app.workspace.revealLeaf(leaf);
		}
	}
}
