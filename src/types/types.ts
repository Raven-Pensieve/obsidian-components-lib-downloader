export type OverwriteMode = "skip" | "rename" | "overwrite";

/**
 * 设置页"同步"按钮的来源:从某个外部插件的设置中读取路径。
 */
export interface FeishuLibrarySyncSource {
	pluginId: string;
	settingKey: string;
}

/**
 * 按扩展名把附件分流到第二个下载目录(如表单库的 .js 脚本)。
 */
export interface FeishuLibrarySecondaryDownload {
	/** downloadPaths 中的存储 key(不能与任何 preset key 冲突) */
	pathKey: string;
	/** 命中这些扩展名(小写、含点,如 ".js")的文件保存到 pathKey 对应目录 */
	extensions: string[];
	/** 默认下载目录,同时用作设置输入框的 placeholder */
	defaultPath: string;
	/** 设置项名称后缀,显示为 "{label} {suffix} 下载目录" */
	settingSuffix: string;
	/** 该目录设置项的同步按钮来源 */
	syncSource?: FeishuLibrarySyncSource;
}

export type FeishuLibraryPresetIcon = "package" | "shapes" | "grid";

export interface FeishuLibraryPresetConfig {
	/** 显示名。不填时回退到 i18n 的 LL.presets[preset],再回退到 preset key */
	label?: string;
	wikiUrl: string;
	contributeUrl?: string;
	targetFolderName: string;
	/** 视图 tab 上展示的图标 */
	icon: FeishuLibraryPresetIcon;
	/** 卡片正文展示的字段 key(按顺序) */
	visibleFieldKeys: string[];
	/** 优先作为卡片标题的字段 key(按顺序精确匹配);未命中时回退通用标题规则 */
	titleFieldKeys?: string[];
	/** 识别"作者"字段的正则,不填用 DEFAULT_AUTHOR_FIELD_PATTERN */
	authorFieldPattern?: RegExp;
	/** 识别"日期/更新时间"字段的正则,不填用 DEFAULT_DATE_FIELD_PATTERN */
	dateFieldPattern?: RegExp;
	/** 识别"预览图"附件分组的正则,不填用 DEFAULT_PREVIEW_GROUP_PATTERN */
	previewGroupPattern?: RegExp;
	/** 默认下载目录,同时用作设置输入框的 placeholder */
	defaultDownloadPath: string;
	/** 主下载目录设置项名称后缀(如 forms 的 "cform") */
	settingSuffix?: string;
	/** 主下载目录设置项的同步按钮来源 */
	syncSource?: FeishuLibrarySyncSource;
	/** 按扩展名分流到第二下载目录的规则 */
	secondaryDownload?: FeishuLibrarySecondaryDownload;
}

export const DEFAULT_AUTHOR_FIELD_PATTERN = /(作者|author)/i;
export const DEFAULT_DATE_FIELD_PATTERN =
	/(更新时间|更新日期|更新时间戳|更新|日期|时间|created|updated|modified|date|time)/i;
export const DEFAULT_PREVIEW_GROUP_PATTERN = /图片展示|图片|image/i;

/**
 * 库 preset 的唯一定义处:新增/修改一个库只需要编辑这里。
 * preset 的显示名默认取 i18n 的 LL.presets[key],也可以直接用 label 字段覆盖。
 */
export const FEISHU_LIBRARY_PRESETS = {
	componentsOfficial: {
		wikiUrl:
			"https://my.feishu.cn/wiki/Bmz3wJSRHiwzWvkfKx5caPawnde?table=tblRk7emhFNjFIQF",
		targetFolderName: "components-official",
		icon: "package",
		visibleFieldKeys: ["描述", "类型", "额外使用说明"],
		titleFieldKeys: ["文本"],
		defaultDownloadPath: "FeishuDownloads/components-official",
		syncSource: { pluginId: "components", settingKey: "folder" },
	},
	components: {
		wikiUrl:
			"https://my.feishu.cn/wiki/GDMjwP9rPiuTFwkg0BhcsOfDnab?table=tblxUkoeHQ9gpFya",
		contributeUrl: "https://qrcode.ravenhogwarts.top/cps-lib-contribute",
		targetFolderName: "components",
		icon: "package",
		visibleFieldKeys: ["描述", "类型", "额外使用说明"],
		titleFieldKeys: ["组件名称"],
		defaultDownloadPath: "FeishuDownloads/components",
		syncSource: { pluginId: "components", settingKey: "folder" },
	},
	xdbjs: {
		wikiUrl:
			"https://my.feishu.cn/wiki/T0F0w57sfigjxukgquvcOmTGnFf?table=tblW7WM3uEAFe4qr",
		contributeUrl:
			"https://qrcode.ravenhogwarts.top/cps-xdbjs-lib-contribute",
		targetFolderName: "xdbjs",
		icon: "grid",
		visibleFieldKeys: ["描述", "类型"],
		titleFieldKeys: ["文本"],
		defaultDownloadPath: "FeishuDownloads/xdbjs",
		syncSource: { pluginId: "components", settingKey: "scriptFolder" },
	},
	forms: {
		wikiUrl:
			"https://my.feishu.cn/wiki/V7SfwXcGmiFqDWkk2Wnc8PCOnPf?table=tblYjPkaaTOujkEY",
		contributeUrl:
			"https://qrcode.ravenhogwarts.top/formflow-lib-contribute",
		targetFolderName: "forms",
		icon: "shapes",
		visibleFieldKeys: ["描述", "类型", "额外说明"],
		titleFieldKeys: ["表单名称"],
		defaultDownloadPath: "FeishuDownloads/forms",
		settingSuffix: "cform",
		syncSource: { pluginId: "form-flow", settingKey: "formFolder" },
		secondaryDownload: {
			pathKey: "formScripts",
			extensions: [".js"],
			defaultPath: "FeishuDownloads/forms/scripts",
			settingSuffix: "JS",
			syncSource: { pluginId: "form-flow", settingKey: "scriptFolder" },
		},
	},
} satisfies Record<string, FeishuLibraryPresetConfig>;

export type FeishuLibraryPreset = keyof typeof FEISHU_LIBRARY_PRESETS;

/**
 * 以统一的宽类型读取某个 preset 的配置。
 * 直接索引 FEISHU_LIBRARY_PRESETS 得到的是各字面量类型的联合,
 * 访问可选字段(如 secondaryDownload)会编译报错,统一走这里。
 */
export function getPresetConfig(
	preset: FeishuLibraryPreset,
): FeishuLibraryPresetConfig {
	return FEISHU_LIBRARY_PRESETS[preset];
}

export function listPresetEntries(): Array<
	[FeishuLibraryPreset, FeishuLibraryPresetConfig]
> {
	return Object.entries(FEISHU_LIBRARY_PRESETS) as Array<
		[FeishuLibraryPreset, FeishuLibraryPresetConfig]
	>;
}

/**
 * 下载目录表:每个 preset 一个 key,外加各 secondaryDownload.pathKey。
 */
export type LibraryDownloadPaths = Record<FeishuLibraryPreset, string> &
	Record<string, string>;

function buildDefaultDownloadPaths(): LibraryDownloadPaths {
	const paths = {} as LibraryDownloadPaths;
	for (const [preset, config] of listPresetEntries()) {
		paths[preset] = config.defaultDownloadPath;
		if (config.secondaryDownload) {
			paths[config.secondaryDownload.pathKey] =
				config.secondaryDownload.defaultPath;
		}
	}
	return paths;
}

export interface IFeishuSettings {
	appId: string;
	appSecret: string;
	defaultLibraryPreset: FeishuLibraryPreset;
	downloadPaths: LibraryDownloadPaths;
	refresh: IFeishuRefreshSettings;
}

/** 库视图卡片布局：瀑布流 / 网格画廊 / 列表 */
export type LibraryViewLayout = "masonry" | "grid" | "list";

export interface IViewSettings {
	layout: LibraryViewLayout;
}

export interface IFeishuRefreshSettings {
	/**
	 * 切换 preset 时是否后台静默刷新（先渲染缓存，再后台 delta 检测）。
	 */
	autoRefreshOnPresetSwitch: boolean;
	/**
	 * 缓存 TTL（分钟）。超过此时间后下次访问会强制重新拉取。0 表示禁用 TTL。
	 */
	cacheTtlMinutes: number;
	/**
	 * 预览图 blob URL 的 TTL（分钟）。0 表示禁用 TTL。
	 */
	previewCacheTtlMinutes: number;
}

export interface DownloadedFileState {
	libraryPreset: FeishuLibraryPreset;
	recordId: string;
	fileToken: string;
	fileName: string;
	targetPath: string;
	downloadedAt: string;
}

export interface IPluginSettings {
	feishu: IFeishuSettings;
	view: IViewSettings;
}

export const DEFAULT_SETTINGS: IPluginSettings = {
	feishu: {
		appId: "",
		appSecret: "",
		defaultLibraryPreset: "components",
		downloadPaths: buildDefaultDownloadPaths(),
		refresh: {
			autoRefreshOnPresetSwitch: true,
			cacheTtlMinutes: 10,
			previewCacheTtlMinutes: 30,
		},
	},
	view: {
		layout: "masonry",
	},
};
