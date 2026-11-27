# 多功能日历待办（uTools 插件）

一款适用于 uTools 8.0+ 的日历插件。界面风格参考 [初韵日历](https://github.com/lion1ou/calendar)，日期数据全部本地计算，不调用第三方日期 API。

## 功能

- 公历月历，支持月/年步进、键盘快捷键
- 农历、节气、节日、生肖、干支、星座、距今天数
- 法定节假日与调休标记（休 / 班）
- 日程待办的增删改，数据保存在本机 uTools 数据库
- 城市选择与天气（可选，需自行配置天气服务）
- 多主题与深浅色适配

## 目录结构

```
.
├── plugin.json              # uTools 插件配置
├── index.html               # 主界面
├── main.js                  # 界面逻辑与 uTools API
├── style.css                # 样式
├── lunar.js                 # 农历/节气算法
├── calendar-data.js         # 节假日/节日常量
├── city-data.js             # 城市与拼音数据
├── preload.js               # Node HTTP 桥接（天气请求用）
├── icon.png                 # 插件图标
└── LICENSE-THIRD-PARTY.txt  # 第三方代码授权声明
```

## 本地安装

1. 在 uTools 插件市场安装「uTools 开发者工具」。
2. 新建项目并选择本目录，点击「安装（开发模式）」。
3. 在 uTools 中输入「日历」「日程」等关键词即可打开插件。

也可以直接把本目录交给开发者工具打包成 `.upx`，再将 `.upx` 拖入 uTools 主输入框安装。

## 天气配置（可选）

天气无法本地计算，插件默认**不发起任何网络请求**。如需天气：

1. 点击天气卡片右上角「设置」。
2. 填写你的和风天气 **API Host** 和 **API Key**。和风公共域名已逐步停用，Host 需在控制台「设置」中查看。
3. 城市从本地城市表中选择；插件会用和风 Geo API 将城市名解析为 location ID 后再请求实时天气。

Host 和 Key 只保存在你本机的 `dbStorage` 中，不会随插件包分发。日程数据也只保存在本机。

## 数据来源

农历算法、节假日与城市数据来自 [lion1ou/calendar](https://github.com/lion1ou/calendar)（MIT License），详见 `LICENSE-THIRD-PARTY.txt`。
