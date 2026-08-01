export type OverwriteMode = "skip" | "rename" | "overwrite";
export type FeishuLibraryPreset =
	| "componentsOfficial"
	| "components"
	| "xdbjs"
	| "forms";

export interface LibraryDownloadPaths {
	componentsOfficial: string;
	xdbjs: string;
	components: string;
	forms: string;
	formScripts: string;
}

export interface FeishuLibraryPresetConfig {
	wikiUrl: string;
	contributeUrl?: string;
	targetFolderName: string;
	visibleFieldKeys: string[];
}

export const FEISHU_LIBRARY_PRESETS: Record<
	FeishuLibraryPreset,
	FeishuLibraryPresetConfig
> = {
	componentsOfficial: {
		wikiUrl:
			"https://my.feishu.cn/wiki/Bmz3wJSRHiwzWvkfKx5caPawnde?table=tblRk7emhFNjFIQF",
		targetFolderName: "components-official",
		visibleFieldKeys: ["描述", "类型", "额外使用说明"],
	},
	components: {
		wikiUrl:
			"https://my.feishu.cn/wiki/GDMjwP9rPiuTFwkg0BhcsOfDnab?table=tblxUkoeHQ9gpFya",
		contributeUrl: "https://qrcode.ravenhogwarts.top/cps-lib-contribute",
		targetFolderName: "components",
		visibleFieldKeys: ["描述", "类型", "额外使用说明"],
	},
	xdbjs: {
		wikiUrl:
			"https://my.feishu.cn/wiki/T0F0w57sfigjxukgquvcOmTGnFf?table=tblW7WM3uEAFe4qr",
		contributeUrl:
			"https://qrcode.ravenhogwarts.top/cps-xdbjs-lib-contribute",
		targetFolderName: "xdbjs",
		visibleFieldKeys: ["描述", "类型"],
	},
	forms: {
		wikiUrl:
			"https://my.feishu.cn/wiki/V7SfwXcGmiFqDWkk2Wnc8PCOnPf?table=tblYjPkaaTOujkEY",
		contributeUrl:
			"https://qrcode.ravenhogwarts.top/formflow-lib-contribute",
		targetFolderName: "forms",
		visibleFieldKeys: ["描述", "类型", "额外说明"],
	},
};

export interface IFeishuSettings {
	appId: string;
	appSecret: string;
	defaultLibraryPreset: FeishuLibraryPreset;
	downloadPaths: LibraryDownloadPaths;
	refresh: IFeishuRefreshSettings;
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
}

export const DEFAULT_SETTINGS: IPluginSettings = {
	feishu: {
		appId: "",
		appSecret: "",
		defaultLibraryPreset: "components",
		downloadPaths: {
			componentsOfficial: "FeishuDownloads/components-official",
			xdbjs: "FeishuDownloads/xdbjs",
			components: "FeishuDownloads/components",
			forms: "FeishuDownloads/forms",
			formScripts: "FeishuDownloads/forms/scripts",
		},
		refresh: {
			autoRefreshOnPresetSwitch: true,
			cacheTtlMinutes: 10,
			previewCacheTtlMinutes: 30,
		},
	},
};
