# [1.3.0](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/compare/1.2.1...1.3.0) (2026-08-02)


### Features

* 更新 xdb 插件官方 wiki 链接 ([160f319](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/160f319d64217858cfbbe252ddfe5e11d5b89721))
* 新增三种布局 ([6209ea0](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/6209ea029fc91e62a5b528fd030c88449907fff3))
* 增量 delta 刷新 ([0e88283](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/0e88283baa3614f22365e80da9349ecfbb9c0b30))


### Performance Improvements

* 派生数据重复计算 ([825b24c](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/825b24c49ddce8b8e62b4bbe097613167f404271))
* appToken 缓存去重、并发限流 + 视口懒加载、预览图磁盘缓存 ([cd3bf19](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/cd3bf191f98fa3af76eab4447000ef7a9f59990d))
* cache.json 体积 ([9e7d06a](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/9e7d06a033f94310f31336dbbeb4a93ed00c76f3))

## [1.2.1](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/compare/1.2.0...1.2.1) (2026-07-16)


### Bug Fixes

* 修复 useSettingsStore 订阅层级问题 ([a87a4a7](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/a87a4a7668376c55b5fcda416068a3c4cda7c359)), closes [#notifyStoreSubscribers](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/issues/notifyStoreSubscribers)

# [1.2.0](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/compare/1.1.1...1.2.0) (2026-07-05)


### Bug Fixes

* 持久化库记录缓存 ([9255e98](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/9255e98812a6343febc345ced834ba0f8f66a4e1))
* 修复切库时其他库预览图被误清理导致的重复下载 ([dcc461d](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/dcc461d2513f3b1a0355a2cf4c08b81c0a33da5d))


### Features

* 修复库缓存不刷新问题，引入 TTL + delta 检测与切库静默刷新 ([7992e8b](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/7992e8b8e59af54a45372b151c89a88ac9974a7e))

## [1.1.1](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/compare/1.1.0...1.1.1) (2026-06-26)


### Features

* 增加库投稿链接 ([6ab6a87](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/6ab6a8714449673140374483b26c1abc4fe530b6))

# [1.1.0](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/compare/1.0.0...1.1.0) (2026-06-25)


### Features

* 增加 tabnav 组件 ([00f36da](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/00f36daef8d553774943354824a4b01a83285d7b))
* 增加对官方组件库的支持 ([d40aa9f](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/d40aa9f1aecb0d0a1a29da9f3dc10be4a4a6949e))
* 重构设置页面 ([02c8928](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/02c89281aa0b0b75c6277db4a82efb628b3b4215))
* 重新优化视图中字段的显示 ([8d48047](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/8d48047af1b1e1218663c5cb8597b7e082fbb1e6))

# 1.0.0 (2026-06-24)


### Features

* 插件初步 ([114f356](https://github.com/Raven-Pensieve/obsidian-components-lib-downloader/commit/114f356d62d535cbc6291703112ca5421d6470ad))
