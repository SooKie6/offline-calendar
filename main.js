// uTools 8 插件入口
utools.onPluginEnter(() => {
  todoData = loadTodos();
  if (appInited) {
    startClock();
    renderCalendar();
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
const WEATHER_HOST_KEY = "calendar/qweatherHost";
const WEATHER_KEY_KEY = "calendar/qweatherKey";
const CITY_KEY = "calendar/city";
const WEEK_START_KEY = "calendar/weekStart";
const DEFAULT_WEATHER_KEY = "";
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
  { name: "玫红", color: "#e11d48" }
];

let weekStart = Number(getStorage(WEEK_START_KEY, 0)) === 1 ? 1 : 0;
let currentYear = new Date().getFullYear();
let currentMonth = new Date().getMonth();
let selectDay = "";
let todoData = loadTodos();
let themeIndex = loadTheme();
let appInited = false;
let dom = null;
let clockTimer = null;
let weatherCache = { city: "", data: null, expire: 0 };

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

function getLocal(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value == null ? fallback : value;
  } catch (err) {
    return fallback;
  }
}

function setLocal(key, value) {
  try {
    localStorage.setItem(key, String(value));
  } catch (err) {
    console.error("保存本地配置失败：", err);
  }
}

function migrateWeatherCredentials() {
  [WEATHER_HOST_KEY, WEATHER_KEY_KEY].forEach((key) => {
    try {
      if (!localStorage.getItem(key)) {
        const synced = utools.dbStorage.getItem(key);
        if (synced) {
          localStorage.setItem(key, synced);
          utools.dbStorage.removeItem(key);
        }
      }
    } catch (err) {
      console.log("迁移天气配置：", err.message);
    }
  });
}

migrateWeatherCredentials();

let weatherHost = getLocal(WEATHER_HOST_KEY, "");
let weatherKey = getLocal(WEATHER_KEY_KEY, DEFAULT_WEATHER_KEY);
let selectedCity = getStorage(CITY_KEY, DEFAULT_CITY);
let cityLocationCache = {};
let cityPickerState = { province: "", city: "" };

function applyTheme() {
  document.documentElement.style.setProperty("--main-color", THEMES[themeIndex].color);
  document.documentElement.style.setProperty("--main-color-soft", THEMES[themeIndex].color + "22");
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

// ========== 参考 lion1ou/calendar 的日期信息计算 ==========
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
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const juJin = Math.round((date - today) / DAY_MS);
  const yearNumDay = Math.floor((date - new Date(year, 0, 1)) / DAY_MS) + 1;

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
    weatherSetting: document.getElementById("weather-setting"),
    citySelectBtn: document.getElementById("city-select-btn"),
    citySelector: document.getElementById("city-selector"),
    citySearch: document.getElementById("city-search"),
    cityColumns: document.getElementById("city-columns"),
    provinceCol: document.getElementById("province-col"),
    cityCol: document.getElementById("city-col"),
    districtCol: document.getElementById("district-col"),
    cityResults: document.getElementById("city-results"),
    weatherModal: document.getElementById("weather-modal"),
    weatherHost: document.getElementById("weather-host"),
    weatherKey: document.getElementById("weather-key"),
    weatherCancel: document.getElementById("weather-cancel"),
    weatherSave: document.getElementById("weather-save"),
    appModal: document.getElementById("app-modal"),
    weekSunday: document.getElementById("week-sunday"),
    weekMonday: document.getElementById("week-monday"),
    appClose: document.getElementById("app-close")
  };

  applyTheme();
  const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  const applyDark = (dark) => document.body.classList.toggle("utools-dark", dark);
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
  dom.appClose.onclick = closeAppModal;
  dom.addTodoBtn.onclick = openAddModal;
  dom.modalCancel.onclick = closeModal;
  dom.modalSave.onclick = saveTodo;
  dom.refreshWeather.onclick = refreshWeather;
  dom.weatherSetting.onclick = openWeatherSetting;
  dom.weatherCancel.onclick = closeWeatherSetting;
  dom.weatherSave.onclick = saveWeatherSetting;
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
  configureWeatherHost();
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
  }
}

function closeThemeList() {
  dom.themeList.classList.remove("open");
  dom.themeBtn.classList.remove("open");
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
}

function closeMonthPicker() {
  dom.monthPicker.classList.remove("open");
  dom.dateTitleBtn.classList.remove("open");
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
  }
}

function closePickerYearList() {
  dom.pickerYearList.classList.remove("open");
  dom.pickerYearBtn.classList.remove("open");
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

function configureWeatherHost() {
  if (typeof window.utoolsApi?.setWeatherHost !== "function") return false;
  if (!weatherHost) return true;
  try {
    window.utoolsApi.setWeatherHost(weatherHost);
    return true;
  } catch (err) {
    if (dom) dom.weatherWind.innerText = err.message;
    return false;
  }
}

function renderWeekHeader() {
  const order = weekStart === 1 ? [1, 2, 3, 4, 5, 6, 0] : [0, 1, 2, 3, 4, 5, 6];
  dom.weekHeader.innerHTML = order
    .map((i) => `<span>${CD.WEEK_NAME_MAP[i].label}</span>`)
    .join("");
}

function setWeekStart(value) {
  weekStart = value;
  setStorage(WEEK_START_KEY, weekStart);
  dom.weekSunday.classList.toggle("active", weekStart === 0);
  dom.weekMonday.classList.toggle("active", weekStart === 1);
  renderWeekHeader();
  renderCalendar();
}

function openAppModal() {
  dom.weekSunday.classList.toggle("active", weekStart === 0);
  dom.weekMonday.classList.toggle("active", weekStart === 1);
  dom.appModal.style.display = "flex";
}

function closeAppModal() {
  dom.appModal.style.display = "none";
}

// ========== 日历渲染 ==========
function renderCalendar() {
  if (!dom?.calendarGrid) return;
  dom.ymTitle.innerText = `${currentYear} 年 ${currentMonth + 1} 月`;
  dom.calendarGrid.innerHTML = "";

  const firstDay = new Date(currentYear, currentMonth, 1);
  const lastDay = new Date(currentYear, currentMonth + 1, 0);
  const prevLastDay = new Date(currentYear, currentMonth, 0);
  const startWeek = (firstDay.getDay() - weekStart + 7) % 7;

  for (let i = startWeek; i > 0; i--) {
    const d = prevLastDay.getDate() - i + 1;
    const pm = currentMonth === 0 ? 11 : currentMonth - 1;
    const py = currentMonth === 0 ? currentYear - 1 : currentYear;
    createDayEl(getDateInfo(py, pm + 1, d), true);
  }

  for (let i = 1; i <= lastDay.getDate(); i++) {
    createDayEl(getDateInfo(currentYear, currentMonth + 1, i), false);
  }

  let totalRender = startWeek + lastDay.getDate();
  let nextDay = 1;
  while (totalRender + nextDay <= 42) {
    const nm = currentMonth === 11 ? 0 : currentMonth + 1;
    const ny = currentMonth === 11 ? currentYear + 1 : currentYear;
    createDayEl(getDateInfo(ny, nm + 1, nextDay++), true);
  }

  renderDetail();
  renderTodoList();
}

function createDayEl(info, isOther) {
  const div = document.createElement("div");
  const classes = ["calendar-day"];
  if (isOther) classes.push("other-month");
  if (info.isToday) classes.push("today");
  if (info.dateKey === selectDay) classes.push("active");
  if (info.isHoliday) classes.push("is-holiday");
  if (info.isWorkDay) classes.push("is-workday");
  if (info.isWeekend && !isOther) classes.push("is-weekend");
  div.className = classes.join(" ");

  const hasTodo = todoData.some((item) => item.date === info.dateKey);
  const labelClass = info.labelType === "lunar" ? "" : ` is-${info.labelType}`;
  div.innerHTML = `
    ${info.badge ? `<span class="day-badge ${info.isWorkDay ? "work" : ""}">${info.badge}</span>` : ""}
    <div class="day-top">
      <span class="day-num">${info.day}</span>
      ${hasTodo ? '<span class="dot"></span>' : ""}
    </div>
    <div class="day-label${labelClass}">${escapeHtml(info.label)}</div>
  `;
  div.onclick = () => selectDate(info.dateKey, isOther);
  dom.calendarGrid.appendChild(div);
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
  selectDay = formatDate(now.getFullYear(), now.getMonth(), now.getDate());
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
  if (dom.weatherModal && dom.weatherModal.style.display === "flex") {
    if (event.key === "Escape") closeWeatherSetting();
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

  const base = new Date(`${todo.date}T${todo.time || "09:00"}:00`).getTime();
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

// ========== 天气：只允许通过 preload 白名单请求 ==========
async function requestQWeather(path, params) {
  if (typeof window.utoolsApi?.qweatherGet !== "function") {
    throw new Error("当前环境不支持安全天气请求");
  }
  if (!configureWeatherHost()) throw new Error("API Host 未授权");
  const host = weatherHost || "devapi.qweather.com";
  const res = await window.utoolsApi.qweatherGet(host, path, params);
  return res.data;
}

function openWeatherSetting() {
  dom.weatherHost.value = weatherHost;
  dom.weatherKey.value = weatherKey;
  dom.weatherModal.style.display = "flex";
}

function closeWeatherSetting() {
  dom.weatherModal.style.display = "none";
}

function saveWeatherSetting() {
  const host = dom.weatherHost.value.trim().replace(/^https?:\/\//, "").replace(/\/$/, "");
  const key = dom.weatherKey.value.trim();
  if (host && typeof window.utoolsApi?.setWeatherHost === "function") {
    try {
      window.utoolsApi.setWeatherHost(host);
    } catch (err) {
      dom.weatherWind.innerText = err.message;
      return;
    }
  }
  weatherHost = host;
  weatherKey = key;
  setLocal(WEATHER_HOST_KEY, weatherHost);
  setLocal(WEATHER_KEY_KEY, weatherKey);
  weatherCache = { city: "", data: null, expire: 0 };
  closeWeatherSetting();
  getWeather();
}

function toggleCitySelector(event) {
  event.stopPropagation();
  const open = dom.citySelector.classList.toggle("open");
  dom.citySelectBtn.classList.toggle("open", open);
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

async function resolveCityLocation(city) {
  if (cityLocationCache[city.adCode]) return cityLocationCache[city.adCode];
  const name = city.cityName || city.countyName;
  const data = await requestQWeather("/geo/v2/city/lookup", {
    key: weatherKey,
    location: name,
    number: 1
  });
  const loc = data.location && data.location[0];
  if (!loc) return null;
  cityLocationCache[city.adCode] = { id: loc.id, lat: loc.lat, lon: loc.lon };
  return cityLocationCache[city.adCode];
}

function refreshWeather() {
  weatherCache = { city: "", data: null, expire: 0 };
  getWeather();
}

async function getWeather() {
  dom.weatherTemp.innerText = "--°C";
  dom.weatherType.innerText = "天气";
  dom.weatherWind.innerText = "正在刷新...";
  dom.cityName.innerText = cityLabel(selectedCity);

  const nowTs = Date.now();
  if (weatherCache.data && weatherCache.expire > nowTs) {
    renderWeatherUI(weatherCache.city, weatherCache.data);
    return;
  }
  if (!weatherHost || !weatherKey) {
    dom.weatherWind.innerText = "请点「设置」填写 Host 和 Key";
    return;
  }

  try {
    const loc = await resolveCityLocation(selectedCity);
    if (!loc) {
      dom.weatherWind.innerText = "未找到该城市";
      return;
    }
    const weatherJson = await requestQWeather("/v7/weather/now", {
      key: weatherKey,
      location: loc.id
    });
    if (weatherJson.code === "200") {
      const label = cityLabel(selectedCity);
      weatherCache = { city: label, data: weatherJson.now, expire: nowTs + 30 * 60 * 1000 };
      renderWeatherUI(label, weatherJson.now);
    } else {
      dom.weatherWind.innerText = weatherJson.error?.detail || "天气接口返回错误";
    }
  } catch (err) {
    console.log("天气网络请求失败：", err);
    dom.weatherWind.innerText = "天气请求失败，点此重试";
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

function renderWeatherUI(city, now) {
  dom.cityName.innerText = city;
  dom.weatherTemp.innerText = `${now.temp}°C`;
  dom.weatherType.innerText = now.text;
  dom.weatherWind.innerText = `${now.windDir}${now.windScale}级 | 湿度${now.humidity}%`;
  dom.weatherVisual.setAttribute("class", `weather-visual ${weatherIconClass(now.text)}`);
}
