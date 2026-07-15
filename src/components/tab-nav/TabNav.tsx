import * as Tabs from "@radix-ui/react-tabs";
import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import "./TabNav.css";

export interface TabNavItem {
	id: string;
	title: string;
	content: React.ReactNode;
	disabled?: boolean;
}

interface TabNavProps {
	tabs: TabNavItem[];
	defaultValue?: string;
	orientation?: "horizontal" | "vertical";
	onChange?: (value: string) => void;
	className?: string;
}

const TabNavImpl: React.FC<TabNavProps> = ({
	tabs,
	defaultValue,
	orientation = "horizontal",
	onChange,
	className,
}) => {
	const enabledTabs = tabs.filter((tab) => !tab.disabled);
	const defaultTab = defaultValue || enabledTabs[0]?.id;
	const scrollContainerRef = useRef<HTMLDivElement>(null);
	const scrollPositionRef = useRef<{ [key: string]: number }>({});
	const [currentTab, setCurrentTab] = useState(defaultTab);

	// 监听标签切换，保存当前滚动位置
	const handleTabChange = useCallback(
		(value: string) => {
			// 保存当前标签的滚动位置
			if (scrollContainerRef.current && currentTab) {
				scrollPositionRef.current[currentTab] =
					scrollContainerRef.current.scrollTop;
			}

			setCurrentTab(value);
			onChange?.(value);

			// 延迟恢复新标签的滚动位置
			window.setTimeout(() => {
				if (
					scrollContainerRef.current &&
					scrollPositionRef.current[value]
				) {
					scrollContainerRef.current.scrollTop =
						scrollPositionRef.current[value];
				}
			}, 0);
		},
		[onChange, currentTab],
	);

	// 在组件更新后保持滚动位置
	useLayoutEffect(() => {
		if (
			scrollContainerRef.current &&
			currentTab &&
			scrollPositionRef.current[currentTab]
		) {
			scrollContainerRef.current.scrollTop =
				scrollPositionRef.current[currentTab];
		}
	});

	// 监听滚动事件，实时保存滚动位置
	const handleScroll = useCallback(() => {
		if (scrollContainerRef.current && currentTab) {
			scrollPositionRef.current[currentTab] =
				scrollContainerRef.current.scrollTop;
		}
	}, [currentTab]);

	return (
		<Tabs.Root
			className={`cld--TabGroup ${className}`}
			defaultValue={defaultTab}
			value={currentTab}
			data-orientation={orientation}
			onValueChange={handleTabChange}
		>
			<Tabs.List className="cld--TabList" data-orientation={orientation}>
				{orientation === "vertical" && (
					<div className="cld--TabResizeBar"></div>
				)}
				{enabledTabs.map((tab) => (
					<Tabs.Trigger
						className="cld--Tab"
						key={tab.id}
						value={tab.id}
					>
						<span className="cld--TabTitle">{tab.title}</span>
					</Tabs.Trigger>
				))}
			</Tabs.List>

			<div
				className="cld--TabPanels"
				ref={scrollContainerRef}
				onScroll={handleScroll}
			>
				{enabledTabs.map((tab) => (
					<Tabs.Content
						className="cld--TabPanel"
						key={tab.id}
						value={tab.id}
					>
						{tab.content}
					</Tabs.Content>
				))}
			</div>
		</Tabs.Root>
	);
};

/**
 * 使用 React.memo 包裹：仅当 props 引用变化时才重渲染。
 * 调用方需保持 `tabs` 数组、`onChange` 等回调的引用稳定（useMemo/useCallback）。
 */
export const TabNav = memo(TabNavImpl);
