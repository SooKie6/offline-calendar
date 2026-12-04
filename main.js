// uTools 8 插件入口
utools.onPluginEnter(() => {
  todoData = loadTodos();
  if (appInited) {
    startClock();
    // uTools 会复用插件进程，currentYear / currentMonth / selectDay 都还是上一次打开时的值。
    // 跨天后直接 renderCalendar() 会把「昨天」继续当成选中日，所以每次进入都必须回到当天。
    goToday();
  }
});

if (typeof utools.onPluginOut === "function") {
  utools.onPluginOut(() => stopClock());
}

if (typeof utools.onScheduleTrigger === "function") {
  utools.onScheduleTrigger(({ code }) => {
    if (!code.startsWith("todo-")) return;
    const todo = todoData.find((item) => item.id === code.slice(5));
    if (typeof utools.showNotification === "function") {
      utools.showNotification(todo ? `${todo.title} 要开始啦` : "日程提醒");
    }
  });
}

const Lunar = window.LunarCalendar;
const CD = window.CalendarData;
const CityData = window.CityData || [];
const PROVINCE_MAP = window.CityProvinceMap || {};
// 部分省市辖区县（如海南 4601xx/4602xx）在源数据里 cityName 为空，按行政区划前缀回填上级市
const prefectureNames = {};
CityData.forEach((city) => {
  const code = String(city.adCode || "");
  if (code.length === 6 && code.slice(4) === "00" && code.slice(2, 4) !== "00") {
    prefectureNames[code.slice(0, 4)] = city.cityName || city.countyName || "";
  }
});
const cityGroups = {};
CityData.forEach((city) => {
  const code = String(city.adCode || "");
  const province = PROVINCE_MAP[code.slice(0, 2)] || "其他";
  const cityName = city.cityName || prefectureNames[code.slice(0, 4)] || city.countyName || "其他";
  if (!cityGroups[province]) cityGroups[province] = {};
  if (!cityGroups[province][cityName]) cityGroups[province][cityName] = [];
  cityGroups[province][cityName].push(city);
});
const provinceNames = Object.keys(cityGroups);
const DAY_MS = 24 * 60 * 60 * 1000;
const TODO_KEY = "calendar/todos";
const THEME_KEY = "calendar/theme";
const WEATHER_ON_KEY = "calendar/weatherOn";
const CITY_KEY = "calendar/city";
const WEEK_START_KEY = "calendar/weekStart";
const LEGACY_QWEATHER_KEYS = ["calendar/qweatherHost", "calendar/qweatherKey"];
const REMIND_OFFSETS = { ontime: 0, "10m": 10 * 60 * 1000, "1h": 60 * 60 * 1000, "1d": 24 * 60 * 60 * 1000 };
const DEFAULT_CITY = {
  adCode: "110000",
  countyName: "北京市",
  cityCode: "010",
  cityName: "北京",
  cityPy: ["beijing"],
  countyPy: ["beijingshi"]
};

const THEMES = [
  { name: "韵紫", color: "#6d2f7d" },
  { name: "海蓝", color: "#3b82f6" },
  { name: "青碧", color: "#0d9488" },
  { name: "暖橙", color: "#ea580c" },
  // 玫红原本取 #e11d48，和「休」的语义红完全同值，主题色与状态色无法区分；
  // 语义色是节假日日历的通用约定，改主题而不是改语义色
  { name: "玫红", color: "#be185d" }
];

let weekStart = Number(getStorage(WEEK_START_KEY, 0)) === 1 ? 1 : 0;
// 模块加载时先按本地日历日初始化一次，initApp / onPluginEnter 再各自校准到当天
const bootDate = new Date();
let currentYear = bootDate.getFullYear();
let currentMonth = bootDate.getMonth();
let selectDay = formatDate(currentYear, currentMonth, bootDate.getDate());
let todoData = loadTodos();
let themeIndex = loadTheme();
let appInited = false;
let dom = null;
let clockTimer = null;
let lastTodayKey = "";
let weatherCache = { city: "", data: null, expire: 0 };
let isDark = false;

function loadTodos() {
  try {
    return utools.dbStorage.getItem(TODO_KEY) || [];
  } catch (err) {
    console.error("读取日程失败：", err);
    return [];
  }
}

function saveTodos() {
  try {
    utools.dbStorage.setItem(TODO_KEY, todoData);
  } catch (err) {
    console.error("保存日程失败：", err);
  }
}

function loadTheme() {
  try {
    const n = Number(utools.dbStorage.getItem(THEME_KEY));
    return Number.isInteger(n) && n >= 0 && n < THEMES.length ? n : 0;
  } catch (err) {
    return 0;
  }
}

function getStorage(key, fallback) {
  try {
    const value = utools.dbStorage.getItem(key);
    return value == null ? fallback : value;
  } catch (err) {
    return fallback;
  }
}

function setStorage(key, value) {
  try {
    utools.dbStorage.setItem(key, value);
  } catch (err) {
    console.error("保存设置失败：", err);
  }
}

// 天气源已换成 Open-Meteo（免费、无需注册和 Key），清掉残留的和风凭据避免留在本地
function clearLegacyWeatherCredentials() {
  LEGACY_QWEATHER_KEYS.forEach((key) => {
    try {
      // 两个存储都先判断键在不在。dbStorage 随账号同步，无条件 removeItem 会让每次启动
      // 都发一次无意义的删除请求；而这两个键自 1.0.1 换掉天气源后本来就不该存在
      if (localStorage.getItem(key) !== null) localStorage.removeItem(key);
      if (utools.dbStorage.getItem(key) != null) utools.dbStorage.removeItem(key);
    } catch (err) {
      console.log("清理旧天气配置：", err.message);
    }
  });
}

clearLegacyWeatherCredentials();

let weatherOn = Number(getStorage(WEATHER_ON_KEY, 1)) !== 0;
let selectedCity = getStorage(CITY_KEY, DEFAULT_CITY);
let cityLocationCache = {};
let cityPickerState = { province: "", city: "" };

function applyTheme() {
  const color = THEMES[themeIndex].color;
  document.documentElement.style.setProperty("--main-color", color);
  // 深色底 #18181c 上 13% 的主题色几乎看不出来，选中格和 hover 都会消失，深色下提到 27%
  document.documentElement.style.setProperty("--main-color-soft", color + (isDark ? "44" : "22"));
}

function applyDark(dark) {
  isDark = Boolean(dark);
  document.body.classList.toggle("utools-dark", isDark);
  applyTheme();
}

// 开关类按钮：视觉 active 与 aria-pressed 必须一起改，否则读屏听不出哪个是选中项
function setPressed(el, pressed) {
  if (!el) return;
  el.classList.toggle("active", pressed);
  el.setAttribute("aria-pressed", pressed ? "true" : "false");
}

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);
}

function formatDate(year, monthIndex, day) {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseDateKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// ========== 时区安全的日期换算 ==========
// 一律用 Date.UTC 把「年月日」压成日历日序号再做加减：
// 用本地零点的毫秒差除以固定 24 小时，在有夏令时的时区里会因为 23/25 小时的
// 那一天而整体偏移一天（Date.UTC 会自动把越界的月/日进位，所以无需自己处理）。
function toUtcDay(year, monthIndex, day) {
  return Date.UTC(year, monthIndex, day) / DAY_MS;
}

function diffDays(yearA, monthIndexA, dayA, yearB, monthIndexB, dayB) {
  return Math.round(toUtcDay(yearA, monthIndexA, dayA) - toUtcDay(yearB, monthIndexB, dayB));
}

function todayKey(now) {
  const date = now || new Date();
  return formatDate(date.getFullYear(), date.getMonth(), date.getDate());
}

// 「YYYY-MM-DD」+「HH:mm[:ss]」显式按本地时区组装时间戳。
// 不要写成 new Date("2026-12-04T09:00:00")：无时区后缀的日期时间串在部分
// Electron / V8 版本上被当成 UTC 解析，提醒会整体偏移一个时区差。
function toLocalTimestamp(dateKey, timeText) {
  const [y, m, d] = String(dateKey || "").split("-").map(Number);
  const parts = String(timeText || "09:00").split(":").map(Number);
  const hh = parts[0];
  const mm = Number.isFinite(parts[1]) ? parts[1] : 0;
  const ss = Number.isFinite(parts[2]) ? parts[2] : 0;
  if (![y, m, d, hh].every(Number.isFinite)) return NaN;
  return new Date(y, m - 1, d, hh, mm, ss).getTime();
}

// ========== 日期信息计算 ==========
function getAstro(month, day) {
  const s = "魔羯水瓶双鱼白羊金牛双子巨蟹狮子处女天秤天蝎射手魔羯";
  const arr = [20, 19, 21, 21, 21, 22, 23, 23, 23, 23, 22, 22];
  return `${s.split("").splice(month * 2 - (day < arr[month - 1] ? 2 : 0), 2).join("")}座`;
}

function getFestival(month, day, weekMonthIndex, week) {
  const names = [];
  const fixed = CD.FESTIVAL_LIST.find((i) => i.day === `${month}-${day}`);
  if (fixed) names.push(fixed.name);
  const weekFestival = CD.FESTIVAL_WEEK_LIST.find(
    (i) => i.month === month && i.week === week && weekMonthIndex === i.weekOfMonth
  );
  if (weekFestival) names.push(weekFestival.name);
  return names.join("/");
}

function getDateInfo(year, month, day) {
  const lunar = Lunar.solar2lunar(year, month, day) || {};
  const rawDate = `${year}-${month}-${day}`;
  const dateKey = formatDate(year, month - 1, day);
  const date = new Date(year, month - 1, day);
  const week = date.getDay();
  const weekMonthIndex = Math.ceil(day / 7);
  const festival = getFestival(month, day, weekMonthIndex, week);
  const isHoliday = CD.HOLIDAY_LIST.includes(rawDate);
  const isWorkDay = CD.WORKDAY_LIST.includes(rawDate);
  const isWeekend = week === 0 || week === 6;

  const now = new Date();
  const juJin = diffDays(year, month - 1, day, now.getFullYear(), now.getMonth(), now.getDate());
  const yearNumDay = diffDays(year, month - 1, day, year, 0, 1) + 1;

  // 小字标签优先级：节日 > 节气 > 农历日期；节日与节气单独标色，便于与平时区分
  let label = "";
  let labelType = "lunar";
  if (festival) {
    label = festival;
    labelType = "festival";
  } else if (lunar.lunarFestival) {
    label = lunar.lunarFestival;
    labelType = "festival";
  } else if (lunar.Term) {
    label = lunar.Term;
    labelType = "term";
  } else {
    label = (lunar.IDayCn === "初一" ? lunar.IMonthCn : lunar.IDayCn) || "";
  }
  const badge = isHoliday ? "休" : isWorkDay ? "班" : "";

  return {
    year, month, day, week, dateKey, rawDate, lunar, festival,
    isHoliday, isWorkDay, isWeekend, isToday: juJin === 0,
    weekStr: `周${CD.WEEK_NAME_MAP[week].label}`,
    astro: getAstro(month, day), juJin, yearNumDay,
    yearNumWeek: Math.ceil(yearNumDay / 7),
    monthNumWeek: weekMonthIndex,
    label, labelType, badge
  };
}

function getSelectedInfo() {
  const [y, m, d] = selectDay.split("-").map(Number);
  return getDateInfo(y, m, d);
}

// ========== 初始化 ==========
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initApp);
} else {
  initApp();
}

function initApp() {
  if (appInited) return;
  appInited = true;

  dom = {
    ymTitle: document.getElementById("ym-title"),
    calendarGrid: document.getElementById("calendar-grid"),
    yearMark: document.getElementById("year-mark"),
    weekHeader: document.getElementById("week-header"),
    dateTitleBtn: document.getElementById("date-title-btn"),
    prevMonthBtn: document.getElementById("prev-month-btn"),
    nextMonthBtn: document.getElementById("next-month-btn"),
    monthPicker: document.getElementById("month-picker"),
    pickerYearBtn: document.getElementById("picker-year-btn"),
    pickerYearCurrent: document.getElementById("picker-year-current"),
    pickerYearList: document.getElementById("picker-year-list"),
    pickerMonths: document.getElementById("picker-months"),
    pickerToday: document.getElementById("picker-today"),
    clock: document.getElementById("clock"),
    themeWrap: document.getElementById("theme-wrap"),
    themeBtn: document.getElementById("theme-btn"),
    themeCurrent: document.getElementById("theme-current"),
    themeList: document.getElementById("theme-list"),
    helpBtn: document.getElementById("help-btn"),
    dateDetail: document.getElementById("date-detail"),
    selectDateText: document.getElementById("select-date"),
    todoList: document.getElementById("todo-list"),
    addTodoBtn: document.getElementById("add-todo"),
    modal: document.getElementById("todo-modal"),
    modalTitle: document.getElementById("modal-title"),
    todoId: document.getElementById("todo-id"),
    todoTitle: document.getElementById("todo-title"),
    todoDate: document.getElementById("todo-date"),
    todoTime: document.getElementById("todo-time"),
    todoDesc: document.getElementById("todo-desc"),
    todoRemind: document.getElementById("todo-remind"),
    modalCancel: document.getElementById("modal-cancel"),
    modalSave: document.getElementById("modal-save"),
    cityName: document.getElementById("city-name"),
    weatherTemp: document.getElementById("weather-temp"),
    weatherType: document.getElementById("weather-type"),
    weatherWind: document.getElementById("weather-wind"),
    weatherVisual: document.getElementById("weather-visual"),
    refreshWeather: document.getElementById("refresh-weather"),
    citySelectBtn: document.getElementById("city-select-btn"),
    citySelector: document.getElementById("city-selector"),
    citySearch: document.getElementById("city-search"),
    cityColumns: document.getElementById("city-columns"),
    provinceCol: document.getElementById("province-col"),
    cityCol: document.getElementById("city-col"),
    districtCol: document.getElementById("district-col"),
    cityResults: document.getElementById("city-results"),
    appModal: document.getElementById("app-modal"),
    weekSunday: document.getElementById("week-sunday"),
    weekMonday: document.getElementById("week-monday"),
    weatherOnBtn: document.getElementById("weather-on"),
    weatherOffBtn: document.getElementById("weather-off"),
    appClose: document.getElementById("app-close")
  };

  const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  // applyDark 内部会再跑一次 applyTheme，深色下的主题色浓度才正确
  applyDark(typeof utools !== "undefined" && utools.isDarkColors ? utools.isDarkColors() : mediaQuery.matches);
  mediaQuery.addEventListener("change", (event) => applyDark(event.matches));

  dom.dateTitleBtn.onclick = toggleMonthPicker;
  dom.prevMonthBtn.onclick = () => changeMonth(-1);
  dom.nextMonthBtn.onclick = () => changeMonth(1);
  dom.pickerYearBtn.onclick = togglePickerYearList;
  dom.pickerYearList.onclick = onPickerYearClick;
  dom.pickerToday.onclick = () => {
    closeMonthPicker();
    goToday();
  };
  dom.themeBtn.onclick = toggleThemeList;
  dom.themeList.onclick = onThemeListClick;
  dom.helpBtn.onclick = openAppModal;
  dom.weekSunday.onclick = () => setWeekStart(0);
  dom.weekMonday.onclick = () => setWeekStart(1);
  dom.weatherOnBtn.onclick = () => setWeatherOn(true);
  dom.weatherOffBtn.onclick = () => setWeatherOn(false);
  dom.appClose.onclick = closeAppModal;
  dom.addTodoBtn.onclick = openAddModal;
  dom.modalCancel.onclick = closeModal;
  dom.modalSave.onclick = saveTodo;
  dom.refreshWeather.onclick = refreshWeather;
  dom.weatherWind.onclick = refreshWeather;
  dom.weatherWind.title = "点击重新获取天气";
  dom.citySelectBtn.onclick = toggleCitySelector;
  dom.citySearch.oninput = () => renderCityPicker(dom.citySearch.value);
  dom.provinceCol.onclick = onCityPickerClick;
  dom.cityCol.onclick = onCityPickerClick;
  dom.districtCol.onclick = onCityPickerClick;
  dom.cityResults.onclick = onCityPickerClick;
  document.addEventListener("click", onDocumentClick);
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopClock();
    else startClock();
  });

  dom.cityName.innerText = selectedCity.countyName || selectedCity.cityName || "选择城市";
  renderThemeList();
  renderWeekHeader();
  startClock();
  goToday();
  setTimeout(getWeather, 200);
}

function renderThemeList() {
  dom.themeCurrent.innerText = THEMES[themeIndex].name;
  dom.themeList.innerHTML = THEMES
    .map((theme, index) => `<button data-theme="${index}" class="${index === themeIndex ? "active" : ""}">${theme.name}</button>`)
    .join("");
}

function toggleThemeList() {
  if (dom.themeList.classList.contains("open")) closeThemeList();
  else {
    renderThemeList();
    dom.themeList.classList.add("open");
    dom.themeBtn.classList.add("open");
    dom.themeBtn.setAttribute("aria-expanded", "true");
  }
}

function closeThemeList() {
  dom.themeList.classList.remove("open");
  dom.themeBtn.classList.remove("open");
  dom.themeBtn.setAttribute("aria-expanded", "false");
}

function onThemeListClick(event) {
  const button = event.target.closest("button[data-theme]");
  if (!button) return;
  changeTheme(Number(button.dataset.theme));
  closeThemeList();
}

function changeTheme(index) {
  if (index < 0 || index >= THEMES.length) return;
  themeIndex = index;
  applyTheme();
  setStorage(THEME_KEY, themeIndex);
  renderThemeList();
}

function clampSelectDay(year, monthIndex) {
  const day = Number(selectDay.split("-")[2]);
  const maxDay = new Date(year, monthIndex + 1, 0).getDate();
  selectDay = formatDate(year, monthIndex, Math.min(day, maxDay));
}

function toggleMonthPicker() {
  if (dom.monthPicker.classList.contains("open")) closeMonthPicker();
  else openMonthPicker();
}

function openMonthPicker() {
  renderMonthPicker();
  dom.monthPicker.classList.add("open");
  dom.dateTitleBtn.classList.add("open");
  dom.dateTitleBtn.setAttribute("aria-expanded", "true");
}

function closeMonthPicker() {
  dom.monthPicker.classList.remove("open");
  dom.dateTitleBtn.classList.remove("open");
  dom.dateTitleBtn.setAttribute("aria-expanded", "false");
  closePickerYearList();
}

function renderPickerYears() {
  dom.pickerYearCurrent.innerText = `${currentYear} 年`;
  const years = [];
  for (let y = 1900; y <= 2100; y++) years.push(y);
  dom.pickerYearList.innerHTML = years
    .map((y) => `<button data-year="${y}" class="${y === currentYear ? "active" : ""}">${y} 年</button>`)
    .join("");
}

function togglePickerYearList() {
  if (dom.pickerYearList.classList.contains("open")) closePickerYearList();
  else {
    renderPickerYears();
    dom.pickerYearList.classList.add("open");
    dom.pickerYearBtn.classList.add("open");
    dom.pickerYearBtn.setAttribute("aria-expanded", "true");
  }
}

function closePickerYearList() {
  dom.pickerYearList.classList.remove("open");
  dom.pickerYearBtn.classList.remove("open");
  dom.pickerYearBtn.setAttribute("aria-expanded", "false");
}

function onPickerYearClick(event) {
  const button = event.target.closest("button[data-year]");
  if (!button) return;
  setPickerYear(Number(button.dataset.year));
  closePickerYearList();
}

function renderMonthPicker() {
  renderPickerYears();
  dom.pickerMonths.innerHTML = Array.from({ length: 12 }, (_, index) => {
    const active = index === currentMonth ? " active" : "";
    return `<button data-month="${index}" class="${active.trim()}">${index + 1}月</button>`;
  }).join("");
  dom.pickerMonths.onclick = (event) => {
    const button = event.target.closest("button[data-month]");
    if (!button) return;
    currentMonth = Number(button.dataset.month);
    clampSelectDay(currentYear, currentMonth);
    closeMonthPicker();
    renderCalendar();
  };
}

function setPickerYear(year) {
  if (!Number.isFinite(year)) return;
  currentYear = year;
  clampSelectDay(currentYear, currentMonth);
  renderCalendar();
  renderPickerYears();
  renderMonthPicker();
}

function updateClock() {
  const now = new Date();
  dom.clock.innerText = now.toTimeString().slice(0, 5);
  // 插件一直开着跨过零点时，「今天」圆点与「距今天」必须跟着翻页，否则会停在昨天
  const key = todayKey(now);
  const crossedMidnight = lastTodayKey !== "" && key !== lastTodayKey;
  lastTodayKey = key;
  if (crossedMidnight) renderCalendar();
}

function startClock() {
  if (clockTimer) return;
  updateClock();
  clockTimer = setInterval(updateClock, 1000);
}

function stopClock() {
  if (!clockTimer) return;
  clearInterval(clockTimer);
  clockTimer = null;
}

function weatherErrorText(err) {
  const msg = String((err && err.message) || err || "未知错误");
  // preload 已经给出中文提示时直接展示，其余一律兜底成中文，界面上不出现英文
  if (/[一-龥]/.test(msg)) return msg;
  if (/ENOTFOUND|EAI_AGAIN/.test(msg)) return "无法解析天气服务域名，请检查网络";
  if (/ECONNREFUSED/.test(msg)) return "无法连接天气服务，可能被防火墙拦截";
  if (/ETIMEDOUT/.test(msg)) return "天气服务连接超时，网络可能受限或需要代理";
  if (/ECONNRESET|EPIPE|socket hang up/.test(msg)) return "连接被中断，可能被网关或代理拦截";
  if (/certificate|self[-_ ]?signed|unable to verify|SSL|TLS/i.test(msg)) return "HTTPS 证书校验失败，通常是代理拦截所致";
  if (/proxy/i.test(msg)) return "网络代理导致请求失败";
  return "天气请求失败，请稍后重试";
}

function renderWeekHeader() {
  const order = weekStart === 1 ? [1, 2, 3, 4, 5, 6, 0] : [0, 1, 2, 3, 4, 5, 6];
  dom.weekHeader.innerHTML = order
    .map((i) => `<span class="${i === 0 || i === 6 ? "is-weekend" : ""}">${CD.WEEK_NAME_MAP[i].label}</span>`)
    .join("");
}

function syncSwitchButtons() {
  setPressed(dom.weekSunday, weekStart === 0);
  setPressed(dom.weekMonday, weekStart === 1);
  setPressed(dom.weatherOnBtn, weatherOn);
  setPressed(dom.weatherOffBtn, !weatherOn);
}

function setWeekStart(value) {
  weekStart = value;
  setStorage(WEEK_START_KEY, weekStart);
  syncSwitchButtons();
  renderWeekHeader();
  renderCalendar();
}

function setWeatherOn(value) {
  weatherOn = Boolean(value);
  setStorage(WEATHER_ON_KEY, weatherOn ? 1 : 0);
  syncSwitchButtons();
  weatherCache = { city: "", data: null, expire: 0 };
  getWeather();
}

function openAppModal() {
  syncSwitchButtons();
  dom.appModal.style.display = "flex";
}

function closeAppModal() {
  dom.appModal.style.display = "none";
}

// ========== 日历渲染 ==========
function renderCalendar() {
  if (!dom?.calendarGrid) return;
  const monthLabel = `${currentYear} 年 ${currentMonth + 1} 月`;
  dom.ymTitle.innerText = monthLabel;
  dom.calendarGrid.setAttribute("aria-label", `${monthLabel} 月历`);
  // 重绘会把全部格子 DOM 换掉，先记下焦点是不是落在月历里，画完再还给选中日那一格
  const hadGridFocus = dom.calendarGrid.contains(document.activeElement);

  const firstDay = new Date(currentYear, currentMonth, 1);
  const lastDay = new Date(currentYear, currentMonth + 1, 0);
  const prevLastDay = new Date(currentYear, currentMonth, 0);
  const startWeek = (firstDay.getDay() - weekStart + 7) % 7;
  // 只渲染到补齐最后一周，不再机械补满 6 行。补满时第 6 行几乎全是跨月日，
  // 既没有留白可用，年份标记也只能压在数字上；改成按周收拢后底部自然腾出一条带
  const weekRows = Math.ceil((startWeek + lastDay.getDate()) / 7);
  dom.calendarGrid.style.setProperty("--week-rows", String(weekRows));
  dom.calendarGrid.innerHTML = "";

  for (let i = startWeek; i > 0; i--) {
    const d = prevLastDay.getDate() - i + 1;
    const pm = currentMonth === 0 ? 11 : currentMonth - 1;
    const py = currentMonth === 0 ? currentYear - 1 : currentYear;
    createDayEl(getDateInfo(py, pm + 1, d), true);
  }

  for (let i = 1; i <= lastDay.getDate(); i++) {
    createDayEl(getDateInfo(currentYear, currentMonth + 1, i), false);
  }

  const nm = currentMonth === 11 ? 0 : currentMonth + 1;
  const ny = currentMonth === 11 ? currentYear + 1 : currentYear;
  const tail = weekRows * 7 - (startWeek + lastDay.getDate());
  for (let i = 1; i <= tail; i++) {
    createDayEl(getDateInfo(ny, nm + 1, i), true);
  }

  renderYearMark();
  renderDetail();
  renderTodoList();
  if (hadGridFocus) {
    const current = dom.calendarGrid.querySelector('[aria-selected="true"]');
    if (current) current.focus();
  }
}

// 底部年份标记：大号年份 + 该月所属的农历年干支与生肖
function renderYearMark() {
  if (!dom.yearMark) return;
  const lunar = Lunar.solar2lunar(currentYear, currentMonth + 1, 1) || {};
  const sub = [lunar.gzYear ? `${lunar.gzYear}年` : "", lunar.Animal ? `${lunar.Animal}年` : ""]
    .filter(Boolean).join(" · ");
  dom.yearMark.innerHTML =
    `<span class="year-mark-sub">${escapeHtml(sub)}</span>` +
    `<span class="year-mark-num">${currentYear}</span>`;
}

function createDayEl(info, isOther) {
  // 格子做成原生 button：Tab 能进来、Enter/Space 能选中、读屏会播报，
  // 用 div + onclick 这三件事全都做不到
  const cell = document.createElement("button");
  const classes = ["calendar-day"];
  if (isOther) classes.push("other-month");
  if (info.isToday) classes.push("today");
  if (info.dateKey === selectDay) classes.push("active");
  if (info.isHoliday) classes.push("is-holiday");
  if (info.isWorkDay) classes.push("is-workday");
  if (info.isWeekend && !isOther) classes.push("is-weekend");
  cell.type = "button";
  cell.className = classes.join(" ");

  const hasTodo = todoData.some((item) => item.date === info.dateKey);
  const labelClass = info.labelType === "lunar" ? "" : ` is-${info.labelType}`;
  const selected = info.dateKey === selectDay;
  // 角标「休/班」和底部小红点都是纯视觉信号，读屏必须靠 aria-label 拿到同等信息
  const spoken = [`${info.year}年${info.month}月${info.day}日`, info.weekStr];
  if (info.label) spoken.push(info.label);
  if (info.badge) spoken.push(info.isWorkDay ? "调休上班" : "法定节假日");
  if (info.isToday) spoken.push("今天");
  if (hasTodo) spoken.push("有日程");
  cell.setAttribute("aria-label", spoken.join("，"));
  cell.setAttribute("aria-selected", selected ? "true" : "false");
  if (info.isToday) cell.setAttribute("aria-current", "date");
  // roving tabindex：Tab 只在月历里停一次并落在选中日，方向键在文档级已能走完整张月历
  cell.tabIndex = selected ? 0 : -1;

  cell.innerHTML = `
    ${info.badge ? `<span class="day-badge ${info.isWorkDay ? "work" : ""}">${info.badge}</span>` : ""}
    <span class="day-top">
      <span class="day-num">${info.day}</span>
      ${hasTodo ? '<span class="dot"></span>' : ""}
    </span>
    <span class="day-label${labelClass}">${escapeHtml(info.label)}</span>
  `;
  cell.onclick = () => selectDate(info.dateKey, isOther);
  dom.calendarGrid.appendChild(cell);
}

function selectDate(dateKey, switchMonth) {
  selectDay = dateKey;
  if (switchMonth) {
    const [y, m] = dateKey.split("-").map(Number);
    currentYear = y;
    currentMonth = m - 1;
  }
  renderCalendar();
}

function changeMonth(offset) {
  const [y, m, d] = selectDay.split("-").map(Number);
  const target = new Date(y, m - 1 + offset, 1);
  const maxDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  currentYear = target.getFullYear();
  currentMonth = target.getMonth();
  selectDay = formatDate(currentYear, currentMonth, Math.min(d, maxDay));
  renderCalendar();
}

function changeYear(offset) {
  const [y, m, d] = selectDay.split("-").map(Number);
  const targetYear = y + offset;
  const maxDay = new Date(targetYear, m, 0).getDate();
  currentYear = targetYear;
  selectDay = formatDate(targetYear, m - 1, Math.min(d, maxDay));
  renderCalendar();
}

function shiftSelectedDays(days) {
  const date = parseDateKey(selectDay);
  date.setDate(date.getDate() + days);
  currentYear = date.getFullYear();
  currentMonth = date.getMonth();
  selectDay = formatDate(currentYear, currentMonth, date.getDate());
  renderCalendar();
}

function goToday() {
  const now = new Date();
  currentYear = now.getFullYear();
  currentMonth = now.getMonth();
  // 只取本地日历日的年 / 月 / 日，不要经过 toISOString() 等 UTC 换算，
  // 否则东八区 00:00-08:00、西半球任意时刻都会退回到昨天。
  selectDay = todayKey(now);
  lastTodayKey = selectDay;
  renderCalendar();
}

function onKeyDown(event) {
  if (dom.themeList && dom.themeList.classList.contains("open")) {
    if (event.key === "Escape") closeThemeList();
    return;
  }
  if (dom.pickerYearList && dom.pickerYearList.classList.contains("open")) {
    if (event.key === "Escape") closePickerYearList();
    return;
  }
  if (dom.monthPicker && dom.monthPicker.classList.contains("open")) {
    if (event.key === "Escape") closeMonthPicker();
    return;
  }
  if (dom.citySelector && dom.citySelector.classList.contains("open")) {
    if (event.key === "Escape") closeCitySelector();
    return;
  }
  if (dom.appModal && dom.appModal.style.display === "flex") {
    if (event.key === "Escape") closeAppModal();
    return;
  }
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

  if (dom.modal && dom.modal.style.display === "flex") {
    if (event.key === "Escape") closeModal();
    return;
  }

  const key = event.key;
  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " ", "Enter", "Escape"].includes(key)) {
    event.preventDefault();
  }
  if (key === "Escape" || key === " " || key === "Enter") return goToday();

  if (event.shiftKey) {
    if (key === "ArrowLeft") return changeMonth(-1);
    if (key === "ArrowRight") return changeMonth(1);
    if (key === "ArrowUp") return changeYear(-1);
    if (key === "ArrowDown") return changeYear(1);
  }
  if (key === "ArrowLeft") return shiftSelectedDays(-1);
  if (key === "ArrowRight") return shiftSelectedDays(1);
  if (key === "ArrowUp") return shiftSelectedDays(-7);
  if (key === "ArrowDown") return shiftSelectedDays(7);
}

// ========== 日期详情 ==========
function renderDetail() {
  const info = getSelectedInfo();
  const juJinStr = `${Math.abs(info.juJin)}天${info.juJin > 0 ? "后" : "前"}`;
  const lunar = info.lunar || {};
  dom.dateDetail.innerHTML = `
    <div class="detail-title">${info.month}月${info.day}日 <span>${info.weekStr}</span></div>
    <div class="detail-lunar">${escapeHtml(lunar.IMonthCn || "")}${escapeHtml(lunar.IDayCn || "")} · ${escapeHtml(lunar.gzYear || "")}年 ${escapeHtml(lunar.Animal || "")}年</div>
    <div class="detail-chips">
      ${info.badge ? `<span class="chip chip-badge">${info.badge}</span>` : ""}
      ${info.festival ? `<span class="chip chip-festival">${escapeHtml(info.festival)}</span>` : ""}
      ${lunar.Term ? `<span class="chip chip-term">${escapeHtml(lunar.Term)}</span>` : ""}
      <span class="chip">${info.astro}</span>
      <span class="chip">${info.juJin === 0 ? "今天" : `距今天 ${juJinStr}`}</span>
      <span class="chip">今年第${info.yearNumDay}天</span>
      <span class="chip">第${info.yearNumWeek}周</span>
    </div>
  `;
}

// ========== 待办日程逻辑 ==========
function renderTodoList() {
  dom.selectDateText.innerText = `【${selectDay}】`;
  dom.todoList.innerHTML = "";
  const dayTodos = todoData.filter((item) => item.date === selectDay);

  if (dayTodos.length === 0) {
    dom.todoList.innerHTML = '<div class="empty-tip">当日暂无日程</div>';
    return;
  }

  dayTodos.forEach((item) => {
    const itemEl = document.createElement("div");
    itemEl.className = "todo-item";
    itemEl.innerHTML = `
      <div class="todo-info">
        <h4>${escapeHtml(item.title)}</h4>
        <div class="todo-time">${escapeHtml(item.time || "无时间")} | ${escapeHtml(item.desc || "无备注")}${item.remind ? " · 已设提醒" : ""}</div>
      </div>
      <div class="todo-operate">
        <button data-id="${escapeHtml(item.id)}" class="edit">编辑</button>
        <button data-id="${escapeHtml(item.id)}" class="del">删除</button>
      </div>
    `;
    dom.todoList.appendChild(itemEl);
  });

  document.querySelectorAll(".edit").forEach((btn) => {
    btn.onclick = () => openEditModal(btn.dataset.id);
  });
  document.querySelectorAll(".del").forEach((btn) => {
    btn.onclick = () => delTodo(btn.dataset.id);
  });
}

function openAddModal() {
  dom.modalTitle.innerText = "新建日程";
  dom.todoId.value = "";
  dom.todoTitle.value = "";
  dom.todoDate.value = selectDay;
  dom.todoTime.value = "09:00";
  dom.todoDesc.value = "";
  dom.todoRemind.value = "";
  dom.modal.style.display = "flex";
}

function openEditModal(id) {
  const todo = todoData.find((t) => t.id === id);
  if (!todo) return;
  dom.modalTitle.innerText = "编辑日程";
  dom.todoId.value = todo.id;
  dom.todoTitle.value = todo.title;
  dom.todoDate.value = todo.date;
  dom.todoTime.value = todo.time || "";
  dom.todoDesc.value = todo.desc || "";
  dom.todoRemind.value = todo.remind || "";
  dom.modal.style.display = "flex";
}

function closeModal() {
  dom.modal.style.display = "none";
}

function reminderCode(id) {
  return `todo-${id}`;
}

function syncTodoReminder(todo) {
  const code = reminderCode(todo.id);
  if (typeof utools.removeSchedule === "function") {
    try {
      utools.removeSchedule(code);
    } catch (err) {
      console.log("移除旧提醒：", err.message);
    }
  }
  if (!todo.remind || !todo.date || typeof utools.requestSchedule !== "function") return;

  const base = toLocalTimestamp(todo.date, todo.time);
  if (!Number.isFinite(base)) return;
  const trigger = base - (REMIND_OFFSETS[todo.remind] || 0);
  if (trigger <= Date.now()) return;

  try {
    const request = utools.requestSchedule({
      code,
      label: `提醒：${todo.title}`,
      trigger
    });
    if (request && typeof request.catch === "function") {
      request.catch((err) => console.error("创建提醒失败：", err));
    }
  } catch (err) {
    console.error("创建提醒失败：", err);
  }
}

function saveTodo() {
  const title = dom.todoTitle.value.trim();
  if (!title) return alert("请输入日程标题");

  const id = dom.todoId.value;
  const todoObj = {
    id: id || Date.now().toString(),
    title,
    date: dom.todoDate.value,
    time: dom.todoTime.value,
    desc: dom.todoDesc.value.trim(),
    remind: dom.todoRemind.value
  };

  if (id) {
    const idx = todoData.findIndex((t) => t.id === id);
    if (idx >= 0) todoData[idx] = todoObj;
  } else {
    todoData.push(todoObj);
  }
  saveTodos();
  syncTodoReminder(todoObj);
  selectDay = todoObj.date;
  const [y, m] = todoObj.date.split("-").map(Number);
  currentYear = y;
  currentMonth = m - 1;
  closeModal();
  renderCalendar();
}

function delTodo(id) {
  if (typeof utools.removeSchedule === "function") {
    try {
      utools.removeSchedule(reminderCode(id));
    } catch (err) {
      console.log("移除提醒：", err.message);
    }
  }
  todoData = todoData.filter((t) => t.id !== id);
  saveTodos();
  renderCalendar();
}

// ========== 天气：Open-Meteo 免费接口，无需注册和 Key，只允许通过 preload 白名单请求 ==========
const GEO_HOST = "geocoding-api.open-meteo.com";
const FORECAST_HOST = "api.open-meteo.com";

async function requestWeather(host, path, params) {
  if (typeof window.utoolsApi?.weatherGet !== "function") {
    throw new Error("uTools 未加载天气桥接（preload.js 未生效）");
  }
  const res = await window.utoolsApi.weatherGet(host, path, params);
  const data = res.data || {};
  if (data.error === true) {
    // Open-Meteo 的 reason 是英文，只写日志，界面上保持中文
    console.log("天气服务拒绝请求：", data.reason);
    throw new Error("天气服务拒绝了本次请求，请稍后重试");
  }
  return data;
}

function toggleCitySelector(event) {
  event.stopPropagation();
  const open = dom.citySelector.classList.toggle("open");
  dom.citySelectBtn.classList.toggle("open", open);
  dom.citySelectBtn.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) {
    dom.citySearch.value = "";
    cityPickerState.province = provinceOf(selectedCity);
    cityPickerState.city = cityNameOf(selectedCity);
    renderCityPicker("");
    dom.citySearch.focus();
  }
}

function closeCitySelector() {
  dom.citySelector.classList.remove("open");
  dom.citySelectBtn.classList.remove("open");
  dom.citySelectBtn.setAttribute("aria-expanded", "false");
}

function onDocumentClick(event) {
  if (dom.citySelector.classList.contains("open")) {
    if (dom.citySelector.contains(event.target) || dom.citySelectBtn.contains(event.target)) return;
    closeCitySelector();
  }
  if (dom.monthPicker.classList.contains("open")) {
    if (dom.monthPicker.contains(event.target) || dom.dateTitleBtn.contains(event.target)) return;
    closeMonthPicker();
  }
  if (dom.themeList.classList.contains("open")) {
    if (dom.themeWrap.contains(event.target)) return;
    closeThemeList();
  }
}

function cityLabel(city) {
  return city.cityName && city.cityName !== city.countyName
    ? `${city.cityName} / ${city.countyName}`
    : city.countyName || city.cityName || "";
}

function cityNameOf(city) {
  const code = String(city.adCode || "");
  return city.cityName || prefectureNames[code.slice(0, 4)] || city.countyName || "";
}

function provinceOf(city) {
  return PROVINCE_MAP[String(city.adCode || "").slice(0, 2)] || "其他";
}

function cityRepresentative(items) {
  return items.find((city) => city.adCode.endsWith("0000")) ||
    items.find((city) => city.countyName === `${city.cityName}市`) ||
    items[0];
}

function selectCity(city) {
  if (!city) return;
  selectedCity = city;
  setStorage(CITY_KEY, city);
  dom.cityName.innerText = cityLabel(city);
  closeCitySelector();
  weatherCache = { city: "", data: null, expire: 0 };
  getWeather();
}

function renderCityPicker(keyword) {
  const k = String(keyword || "").trim().toLowerCase();
  if (k) {
    dom.cityColumns.style.display = "none";
    dom.cityResults.style.display = "block";
    const matched = CityData.filter((city) =>
      [provinceOf(city), cityNameOf(city), city.countyName, ...(city.cityPy || []), ...(city.countyPy || [])]
        .some((value) => String(value || "").toLowerCase().includes(k))
    );
    const results = matched.slice(0, 200);
    dom.cityResults.innerHTML = results.length
      ? results.map((city) => `
          <button class="city-item result-item" data-adcode="${escapeHtml(city.adCode)}">
            <span>${escapeHtml(provinceOf(city))} / ${escapeHtml(cityNameOf(city))} / ${escapeHtml(city.countyName)}</span>
          </button>`).join("") +
        (matched.length > results.length
          ? `<div class="city-empty">共匹配 ${matched.length} 条，仅显示前 ${results.length} 条，可继续输入缩小范围</div>`
          : "")
      : '<div class="city-empty">没有匹配城市</div>';
    dom.cityResults.scrollTop = 0;
    return;
  }

  dom.cityColumns.style.display = "grid";
  dom.cityResults.style.display = "none";
  renderProvinceColumn();
  renderCityColumn();
  renderDistrictColumn();
}

function renderProvinceColumn() {
  dom.provinceCol.innerHTML = `<div class="city-col-title">省 / 直辖市 · ${provinceNames.length}</div>` +
    provinceNames.map((name) => `
      <button class="city-item ${name === cityPickerState.province ? "active" : ""}" data-province="${escapeHtml(name)}">${escapeHtml(name)}</button>
    `).join("");
}

function renderCityColumn() {
  const cities = Object.keys(cityGroups[cityPickerState.province] || {});
  dom.cityCol.innerHTML = `<div class="city-col-title">市 · ${cities.length}</div>` +
    (cities.length
      ? cities.map((name) => `
          <button class="city-item ${name === cityPickerState.city ? "active" : ""}" data-city="${escapeHtml(name)}">${escapeHtml(name)}</button>
        `).join("")
      : '<div class="city-empty">请选择省份</div>');
}

function renderDistrictColumn() {
  const items = cityGroups[cityPickerState.province]?.[cityPickerState.city] || [];
  if (!items.length) {
    dom.districtCol.innerHTML = '<div class="city-col-title">区 / 县</div><div class="city-empty">请选择城市</div>';
    return;
  }
  const representative = cityRepresentative(items);
  const districts = items
    .filter((city) => city !== representative)
    .map((city) => `
      <button class="city-item ${city.adCode === selectedCity.adCode ? "active" : ""}" data-adcode="${escapeHtml(city.adCode)}">${escapeHtml(city.countyName)}</button>
    `).join("");
  dom.districtCol.innerHTML = `<div class="city-col-title">区 / 县 · ${items.length}</div>` +
    `<button class="city-item city-all ${representative.adCode === selectedCity.adCode ? "active" : ""}" data-adcode="${escapeHtml(representative.adCode)}">全市 / 本市</button>` +
    districts;
}

function onCityPickerClick(event) {
  // 列表面板会就地重渲染，被点击的按钮随即脱离 DOM；
  // 若不阻止冒泡，document 上的“点击外部关闭”会把它当成外部点击而关掉整个面板。
  event.stopPropagation();
  const provinceButton = event.target.closest("button[data-province]");
  if (provinceButton) {
    cityPickerState.province = provinceButton.dataset.province;
    cityPickerState.city = "";
    renderCityPicker("");
    return;
  }
  const cityButton = event.target.closest("button[data-city]");
  if (cityButton) {
    cityPickerState.city = cityButton.dataset.city;
    renderCityPicker("");
    return;
  }
  const adCodeButton = event.target.closest("button[data-adcode]");
  if (adCodeButton) {
    selectCity(CityData.find((city) => city.adCode === adCodeButton.dataset.adcode));
  }
}

// WMO 天气代码 → 中文描述（Open-Meteo 用 weather_code 表示天气现象）
const WMO_TEXT = {
  0: "晴", 1: "晴间多云", 2: "多云", 3: "阴",
  45: "雾", 48: "雾凇",
  51: "毛毛雨", 53: "毛毛雨", 55: "毛毛雨",
  56: "冻毛毛雨", 57: "冻毛毛雨",
  61: "小雨", 63: "中雨", 65: "大雨",
  66: "冻雨", 67: "冻雨",
  71: "小雪", 73: "中雪", 75: "大雪", 77: "雪粒",
  80: "阵雨", 81: "阵雨", 82: "强阵雨",
  85: "阵雪", 86: "阵雪",
  95: "雷阵雨", 96: "雷阵雨伴冰雹", 99: "雷阵雨伴冰雹"
};

const WIND_DIRS = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];

function windDirText(degrees) {
  const value = Number(degrees);
  if (!Number.isFinite(value)) return "";
  return WIND_DIRS[Math.round((((value % 360) + 360) % 360) / 45) % 8] + "风";
}

async function resolveCityLocation(city) {
  if (cityLocationCache[city.adCode]) return cityLocationCache[city.adCode];
  const name = city.cityName || city.countyName;
  const data = await requestWeather(GEO_HOST, "/v1/search", {
    name,
    language: "zh",
    count: 1
  });
  const result = data.results && data.results[0];
  if (!result) throw new Error(`天气服务地点库未收录「${name}」，请换上级城市`);
  cityLocationCache[city.adCode] = { lat: result.latitude, lon: result.longitude };
  return cityLocationCache[city.adCode];
}

function refreshWeather() {
  weatherCache = { city: "", data: null, expire: 0 };
  getWeather();
}

async function getWeather() {
  dom.cityName.innerText = cityLabel(selectedCity);

  if (!weatherOn) {
    dom.weatherTemp.innerText = "--°C";
    dom.weatherType.innerText = "天气";
    dom.weatherWind.innerText = "天气已关闭，可在「?」设置里开启";
    return;
  }

  dom.weatherTemp.innerText = "--°C";
  dom.weatherType.innerText = "天气";
  dom.weatherWind.innerText = "正在刷新...";

  const nowTs = Date.now();
  if (weatherCache.data && weatherCache.expire > nowTs) {
    renderWeatherUI(weatherCache.city, weatherCache.data);
    return;
  }

  try {
    const loc = await resolveCityLocation(selectedCity);
    const data = await requestWeather(FORECAST_HOST, "/v1/forecast", {
      latitude: loc.lat,
      longitude: loc.lon,
      current: "temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m",
      timezone: "auto",
      wind_speed_unit: "kmh"
    });
    if (!data.current) throw new Error("天气服务未返回实时数据");
    const label = cityLabel(selectedCity);
    weatherCache = { city: label, data: data.current, expire: nowTs + 10 * 60 * 1000 };
    renderWeatherUI(label, data.current);
  } catch (err) {
    console.log("天气请求失败：", err);
    dom.weatherWind.innerText = `${weatherErrorText(err)}（点右侧 ↻ 重试）`;
  }
}

function weatherIconClass(text) {
  const value = String(text || "");
  if (/雪|冰雹/.test(value)) return "icon-snow";
  if (/雨/.test(value)) return "icon-rain";
  if (/雾|霾|沙尘/.test(value)) return "icon-haze";
  if (/多云|阴/.test(value)) return "icon-cloudy";
  return "icon-sunny";
}

function renderWeatherUI(city, current) {
  const text = WMO_TEXT[current.weather_code] || "未知";
  dom.cityName.innerText = city;
  dom.weatherTemp.innerText = `${Math.round(current.temperature_2m)}°C`;
  dom.weatherType.innerText = text;
  dom.weatherWind.innerText =
    `${windDirText(current.wind_direction_10m)}${Math.round(current.wind_speed_10m)}km/h | 湿度${current.relative_humidity_2m}%`;
  dom.weatherVisual.setAttribute("class", `weather-visual ${weatherIconClass(text)}`);
}
