import { SetupGuidePanel } from "@src/components/SetupGuidePanel";
import { TabNav } from "@src/components/tab-nav/TabNav";
import usePluginSettings from "@src/hook/usePluginSettings";
import useSettingsStore from "@src/hook/useSettingsStore";
import { LL } from "@src/i18n/i18n";
import { getPresetLabel } from "@src/i18n/preset";
import CPlugin from "@src/main";
import type SettingsStore from "@src/settings/SettingsStore";
import { ButtonComponent, Notice, Setting, SettingGroup } from "obsidian";
import { FC, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

type ExternalPluginState = {
	installed: boolean;
	enabled: boolean;
	settings?: Record<string, string | undefined>;
};

/**
 * 仅订阅“是否已填写飞书凭据”这一派生布尔值。
 * useSyncExternalStore 用 Object.is 比较 snapshot，因此只有该布尔值翻转时才会触发重渲染，
 * 避免每次在输入框敲键（appId/appSecret 变化）都让 Settings 顶层、TabNav 整树重渲染。
 */
function useHasFeishuCredentials(settingsStore: SettingsStore): boolean {
	return useSyncExternalStore(settingsStore.store.subscribe, () =>
		hasFeishuCredentials(settingsStore.settings),
	);
}

export const Settings: FC = () => {
	const settingsStore = useSettingsStore();
	const hasCredentials = useHasFeishuCredentials(settingsStore);

	const defaultTab = useMemo(
		() => (hasCredentials ? "general" : "guide"),
		[hasCredentials],
	);

	// tabs 数组只在挂载时构建一次，保持引用稳定。
	// LL.*() 在运行期不会切换 locale，原实现也未订阅 locale 变化，行为保持一致。
	const tabs = useMemo(
		() => [
			{
				id: "general",
				title: LL.settings.tabs.general(),
				content: <GeneralSettingsPanel />,
			},
			{
				id: "guide",
				title: LL.settings.tabs.guide(),
				content: <SetupGuidePanel />,
			},
		],
		[],
	);

	return <TabNav defaultValue={defaultTab} tabs={tabs} />;
};

/**
 * Obsidian 的 TextComponent / DropdownComponent / ToggleComponent
 * 均提供 getValue/setValue 接口，统一抽象以便 sync effect 命令式同步。
 * 使用方法语法以启用 bivariance，避免与 Obsidian 组件签名（如 setValue(value: string): this）冲突。
 */
type Widget = {
	getValue(): unknown;
	setValue(value: unknown): unknown;
};

/**
 * 一个设置项的绑定信息。
 * - widget: Obsidian 控件实例
 * - format: 可选的值格式化函数，用于弥合 settings 存储类型与控件 getValue() 返回类型之间的差异。
 *   例如 number 类型的 cacheTtlMinutes 在 settings 中是 number，但 TextComponent.getValue() 返回 string，
 *   需传入 String 作为 format，使 sync 比较时统一为 string。
 */
type WidgetBinding = {
	widget: Widget;
	format?: (value: unknown) => unknown;
};

const GeneralSettingsPanel: FC = () => {
	const settingsStore = useSettingsStore();
	const settings = usePluginSettings(settingsStore);
	const generalRef = useRef<HTMLDivElement>(null);

	// 始终指向最新的 settings，供 mount effect 在挂载时读取初始值
	const settingsRef = useRef(settings);
	useEffect(() => {
		settingsRef.current = settings;
	});

	// 跟踪每个输入控件，settings 变化时命令式同步（不重建 Setting 实例）
	const widgetsRef = useRef<Map<string, WidgetBinding>>(new Map());

	// 仅在挂载时创建一次 Obsidian Setting 实例，避免每次输入销毁/重建导致输入框失焦。
	// settingsStore 由 SettingsStoreContext.Provider 提供一次性的稳定引用。
	useEffect(() => {
		const el = generalRef.current;
		if (!el) return;

		const widgets = widgetsRef.current;
		widgets.clear();

		// 局部注册工具：把组件登记到 widgets Map 中以便后续同步。
		// format 用于 number 等需要类型转换的字段（settings 存 number，控件返回 string）。
		const register = (
			path: string,
			component: Widget,
			format?: (value: unknown) => unknown,
		) => {
			widgets.set(path, { widget: component, format });
		};

		// 挂载时读取一次最新的 settings 作为初始值
		const s = settingsRef.current;

		new Setting(el).setName(LL.common.appId()).addText((text) => {
			register("feishu.appId", text);
			text.setPlaceholder(LL.settings.appIdPlaceholder())
				.setValue(s.feishu.appId)
				.onChange(async (value) => {
					await settingsStore.updateSettingByPath(
						"feishu.appId",
						value.trim(),
					);
				});
		});

		new Setting(el).setName(LL.common.appSecret()).addText((text) => {
			register("feishu.appSecret", text);
			text.inputEl.type = "password";
			text.setPlaceholder(LL.settings.appSecretPlaceholder())
				.setValue(s.feishu.appSecret)
				.onChange(async (value) => {
					await settingsStore.updateSettingByPath(
						"feishu.appSecret",
						value.trim(),
					);
				});
		});

		new Setting(el)
			.setName(LL.settings.defaultLibraryPreset())
			.addDropdown((dropdown) => {
				register("feishu.defaultLibraryPreset", dropdown);
				for (const preset of Object.keys(s.feishu.downloadPaths)) {
					if (preset === "formScripts") continue;
					dropdown.addOption(
						preset,
						getPresetLabel(
							preset as keyof typeof s.feishu.downloadPaths &
								(
									| "componentsOfficial"
									| "components"
									| "xdbjs"
									| "forms"
								),
						),
					);
				}

				dropdown
					.setValue(s.feishu.defaultLibraryPreset)
					.onChange(async (value) => {
						await settingsStore.updateSettingByPath(
							"feishu.defaultLibraryPreset",
							value,
						);
					});
			});

		new Setting(el)
			.setName(LL.settings.downloadPathGroupTitle())
			.setDesc(LL.settings.syncHint())
			.setHeading();

		const folderSettingsGroup = new SettingGroup(el);

		folderSettingsGroup.addSetting((setting) => {
			setting
				.setName(
					LL.settings.componentsDownloadPath({
						label: getPresetLabel("componentsOfficial"),
					}),
				)
				.addText((text) => {
					register("feishu.downloadPaths.componentsOfficial", text);
					text.setPlaceholder(
						LL.settings.componentsOfficialPathPlaceholder(),
					)
						.setValue(s.feishu.downloadPaths.componentsOfficial)
						.onChange(async (value) => {
							await settingsStore.updateSettingByPath(
								"feishu.downloadPaths.componentsOfficial",
								value.trim(),
							);
						});
				})
				.addButton((button) => {
					configureSyncButton(
						button,
						LL.settings.syncTooltip({ path: "components.folder" }),
						async () => {
							await syncExternalSetting({
								settingsStore,
								pluginId: "components",
								settingKey: "folder",
								targetPath:
									"feishu.downloadPaths.componentsOfficial",
								label: LL.settings.componentsDownloadPath({
									label: getPresetLabel("components"),
								}),
							});
						},
					);
				});
		});

		folderSettingsGroup.addSetting((setting) => {
			setting
				.setName(
					LL.settings.componentsDownloadPath({
						label: getPresetLabel("components"),
					}),
				)
				.addText((text) => {
					register("feishu.downloadPaths.components", text);
					text.setPlaceholder(LL.settings.componentsPathPlaceholder())
						.setValue(s.feishu.downloadPaths.components)
						.onChange(async (value) => {
							await settingsStore.updateSettingByPath(
								"feishu.downloadPaths.components",
								value.trim(),
							);
						});
				})
				.addButton((button) => {
					configureSyncButton(
						button,
						LL.settings.syncTooltip({ path: "components.folder" }),
						async () => {
							await syncExternalSetting({
								settingsStore,
								pluginId: "components",
								settingKey: "folder",
								targetPath: "feishu.downloadPaths.components",
								label: LL.settings.componentsDownloadPath({
									label: getPresetLabel("components"),
								}),
							});
						},
					);
				});
		});

		folderSettingsGroup.addSetting((setting) => {
			setting
				.setName(
					LL.settings.xdbjsDownloadPath({
						label: getPresetLabel("xdbjs"),
					}),
				)
				.addText((text) => {
					register("feishu.downloadPaths.xdbjs", text);
					text.setPlaceholder(LL.settings.xdbjsPathPlaceholder())
						.setValue(s.feishu.downloadPaths.xdbjs)
						.onChange(async (value) => {
							await settingsStore.updateSettingByPath(
								"feishu.downloadPaths.xdbjs",
								value.trim(),
							);
						});
				})
				.addButton((button) => {
					configureSyncButton(
						button,
						LL.settings.syncTooltip({
							path: "components.scriptFolder",
						}),
						async () => {
							await syncExternalSetting({
								settingsStore,
								pluginId: "components",
								settingKey: "scriptFolder",
								targetPath: "feishu.downloadPaths.xdbjs",
								label: LL.settings.xdbjsDownloadPath({
									label: getPresetLabel("xdbjs"),
								}),
							});
						},
					);
				});
		});

		folderSettingsGroup.addSetting((setting) => {
			setting
				.setName(
					LL.settings.formsCformDownloadPath({
						label: getPresetLabel("forms"),
					}),
				)
				.addText((text) => {
					register("feishu.downloadPaths.forms", text);
					text.setPlaceholder(LL.settings.formsPathPlaceholder())
						.setValue(s.feishu.downloadPaths.forms)
						.onChange(async (value) => {
							await settingsStore.updateSettingByPath(
								"feishu.downloadPaths.forms",
								value.trim(),
							);
						});
				})
				.addButton((button) => {
					configureSyncButton(
						button,
						LL.settings.syncTooltip({
							path: "form-flow.formFolder",
						}),
						async () => {
							await syncExternalSetting({
								settingsStore,
								pluginId: "form-flow",
								settingKey: "formFolder",
								targetPath: "feishu.downloadPaths.forms",
								label: LL.settings.formsCformDownloadPath({
									label: getPresetLabel("forms"),
								}),
							});
						},
					);
				});
		});

		folderSettingsGroup.addSetting((setting) => {
			setting
				.setName(
					LL.settings.formsJsDownloadPath({
						label: getPresetLabel("forms"),
					}),
				)
				.addText((text) => {
					register("feishu.downloadPaths.formScripts", text);
					text.setPlaceholder(
						LL.settings.formScriptsPathPlaceholder(),
					)
						.setValue(s.feishu.downloadPaths.formScripts)
						.onChange(async (value) => {
							await settingsStore.updateSettingByPath(
								"feishu.downloadPaths.formScripts",
								value.trim(),
							);
						});
				})
				.addButton((button) => {
					configureSyncButton(
						button,
						LL.settings.syncTooltip({
							path: "form-flow.scriptFolder",
						}),
						async () => {
							await syncExternalSetting({
								settingsStore,
								pluginId: "form-flow",
								settingKey: "scriptFolder",
								targetPath: "feishu.downloadPaths.formScripts",
								label: LL.settings.formsJsDownloadPath({
									label: getPresetLabel("forms"),
								}),
							});
						},
					);
				});
		});

		new Setting(el)
			.setName(LL.settings.refreshGroupTitle())
			.setDesc(LL.settings.refreshGroupDesc())
			.setHeading();

		const refreshGroup = new SettingGroup(el);

		refreshGroup.addSetting((setting) => {
			setting
				.setName(LL.settings.autoRefreshOnPresetSwitch())
				.setDesc(LL.settings.autoRefreshOnPresetSwitchDesc())
				.addToggle((toggle) => {
					register(
						"feishu.refresh.autoRefreshOnPresetSwitch",
						toggle,
					);
					toggle
						.setValue(s.feishu.refresh.autoRefreshOnPresetSwitch)
						.onChange(async (value) => {
							await settingsStore.updateSettingByPath(
								"feishu.refresh.autoRefreshOnPresetSwitch",
								value,
							);
						});
				});
		});

		refreshGroup.addSetting((setting) => {
			setting
				.setName(LL.settings.cacheTtlMinutes())
				.setDesc(LL.settings.cacheTtlMinutesDesc())
				.addText((text) => {
					register("feishu.refresh.cacheTtlMinutes", text, String);
					text.inputEl.type = "number";
					text.inputEl.min = "0";
					text.setValue(
						String(s.feishu.refresh.cacheTtlMinutes),
					).onChange(async (value) => {
						const minutes = Number.parseInt(value.trim(), 10);
						if (Number.isFinite(minutes) && minutes >= 0) {
							await settingsStore.updateSettingByPath(
								"feishu.refresh.cacheTtlMinutes",
								minutes,
							);
						}
					});
				});
		});

		refreshGroup.addSetting((setting) => {
			setting
				.setName(LL.settings.previewCacheTtlMinutes())
				.setDesc(LL.settings.previewCacheTtlMinutesDesc())
				.addText((text) => {
					register(
						"feishu.refresh.previewCacheTtlMinutes",
						text,
						String,
					);
					text.inputEl.type = "number";
					text.inputEl.min = "0";
					text.setValue(
						String(s.feishu.refresh.previewCacheTtlMinutes),
					).onChange(async (value) => {
						const minutes = Number.parseInt(value.trim(), 10);
						if (Number.isFinite(minutes) && minutes >= 0) {
							await settingsStore.updateSettingByPath(
								"feishu.refresh.previewCacheTtlMinutes",
								minutes,
							);
						}
					});
				});
		});

		return () => {
			el.empty();
			widgets.clear();
		};
	}, [settingsStore]);

	/**
	 * settings 变化时命令式同步各控件值，避免重建 Setting 实例。
	 * 自动遍历所有已注册的 widget，通过 getSettingByPath 取最新值并按需 format，
	 * 因此新增设置项时只需在 mount effect 中调用一次 register，无需在此处维护清单。
	 *
	 * 关键点：当用户正在某个输入框敲键时，控件的 getValue() 已与 settings 一致，
	 * 因此不会触发 DOM 写入，输入框焦点/光标得以保留。
	 * 外部变更（如同步按钮）则会真实写入新值。
	 */
	useEffect(() => {
		for (const [path, { widget, format }] of widgetsRef.current) {
			const raw = settingsStore.getSettingByPath(path);
			const value = format ? format(raw) : raw;
			if (widget.getValue() !== value) {
				widget.setValue(value);
			}
		}
	}, [settings, settingsStore]);

	return <div ref={generalRef} />;
};

function hasFeishuCredentials(settings: ReturnType<typeof usePluginSettings>) {
	return Boolean(
		settings.feishu.appId.trim() && settings.feishu.appSecret.trim(),
	);
}

function configureSyncButton(
	button: ButtonComponent,
	tooltip: string,
	onClick: () => Promise<void>,
) {
	button
		.setIcon("refresh-cw")
		.setTooltip(tooltip)
		.onClick(() => {
			void onClick();
		});
}

async function syncExternalSetting({
	settingsStore,
	pluginId,
	settingKey,
	targetPath,
	label,
}: {
	settingsStore: ReturnType<typeof useSettingsStore>;
	pluginId: string;
	settingKey: string;
	targetPath: string;
	label: string;
}) {
	const pluginState = getExternalPluginState(settingsStore.plugin, pluginId);
	if (!pluginState.installed) {
		new Notice(LL.settings.notices.pluginNotInstalled({ pluginId }));
		return;
	}

	if (!pluginState.enabled) {
		new Notice(LL.settings.notices.pluginNotEnabled({ pluginId }));
		return;
	}

	const value = pluginState.settings?.[settingKey];
	if (!value) {
		new Notice(
			LL.settings.notices.settingNotFound({ pluginId, settingKey }),
		);
		return;
	}

	await settingsStore.updateSettingByPath(targetPath, value);
	new Notice(LL.settings.notices.synced({ label }));
}

function getExternalPluginState(plugin: CPlugin, pluginId: string) {
	type EnabledPluginState = {
		settings?: Record<string, string | undefined>;
	};

	type PluginManagerState = {
		plugins: Record<string, EnabledPluginState | undefined>;
		manifests: Record<string, object | undefined>;
	};

	const appWithPlugins = plugin.app as CPlugin["app"] & {
		plugins: PluginManagerState;
	};
	const enabledPlugin = appWithPlugins.plugins.plugins[pluginId];

	return {
		installed: Boolean(appWithPlugins.plugins.manifests[pluginId]),
		enabled: Boolean(enabledPlugin),
		settings: enabledPlugin?.settings,
	} satisfies ExternalPluginState;
}
