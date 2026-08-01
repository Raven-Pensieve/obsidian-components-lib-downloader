import { FeishuLibraryPreset, getPresetConfig } from "@src/types/types";
import { LL } from "./i18n";

export function getPresetLabel(preset: FeishuLibraryPreset) {
	const config = getPresetConfig(preset);
	if (config.label) {
		return config.label;
	}

	// i18n 的 presets 表按 preset key 组织;新增 preset 未补翻译时回退到 key 本身
	const labels = LL.presets as unknown as Partial<
		Record<string, () => string>
	>;
	return labels[preset]?.() ?? preset;
}
