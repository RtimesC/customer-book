import {
  today, emptyState, newCustomer, newReport, reportText, searchKey,
  duplicateGroups, parseReports, importReports, mergeCustomers, dateKey, makeBackup,
  readBackup, openStorage, templateFirstLine
} from "./data.mjs";
import {
  BackupUnlockError, validateBackupPassword, encryptBackup, readEncryptedEnvelope, decryptBackup
} from "./backup.mjs";

const byId = (id) => document.getElementById(id);
const content = byId("content");
const notice = byId("notice");
const dialog = byId("confirmation");
const actionButtons = document.querySelectorAll(".navigation button");
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);
const button = (label, action, attributes = "") =>
  '<button type="button" data-action="' + action + '" ' + attributes + '>' + escape(label) + '</button>';
const onId = (id) => 'data-id="' + escape(id) + '"';
const field = (label, name, value, options = "", layout = "") =>
  '<label class="field ' + layout + '">' + escape(label) +
  '<input name="' + name + '" value="' + escape(value) + '" ' + options + '></label>';
const numberText = (count, unit) => String(count) + " " + unit;
const REPORTS_PER_BATCH = 30;

let storage;
let state = emptyState();
let page = "customers";
let editId = "";
let detailId = "";
let query = "";
let customerFilter = "all";
let selecting = false;
const selected = new Set();
let reportTab = "queue";
let historyLimit = 25;
let busy = false;
let pending = Promise.resolve();

function message(value = "", isError = false) {
  notice.hidden = !value;
  notice.classList.toggle("error", isError);
  notice.textContent = value;
}

function write(update) {
  const operation = pending.then(async () => {
    const response = await storage.update(update);
    state = response.state;
    return response.result;
  });
  pending = operation.catch(() => {});
  return operation;
}

function run(task) {
  if (busy) return;
  busy = true;
  Promise.resolve().then(task)
    .catch((error) => message(error.message || "操作失败，请重试。", true))
    .finally(() => { busy = false; });
}

function ask(title, description, confirmLabel) {
  byId("dialog-title").textContent = title;
  byId("dialog-body").textContent = description;
  byId("dialog-confirm").textContent = confirmLabel;
  dialog.returnValue = "";
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true });
    dialog.showModal();
  });
}

function askBackupPassword(mode, error = "") {
  const prompt = byId("backup-password-dialog");
  const form = byId("backup-password-form");
  const password = form.elements.password;
  const repeat = form.elements.repeat;
  const exporting = mode === "export";
  const errorText = byId("backup-password-error");
  const cancel = byId("backup-password-cancel");
  const showError = (value) => {
    errorText.textContent = value;
    errorText.hidden = !value;
  };
  form.reset();
  byId("backup-password-title").textContent = exporting ? "设置备份密码" : "解锁备份";
  byId("backup-password-description").textContent = exporting
    ? "用至少 12 个字符的密码。恢复时需要这次设定的密码，请单独保管。"
    : "输入导出这份备份时设置的密码。";
  byId("backup-password-submit").textContent = exporting ? "加密并导出" : "解锁";
  byId("backup-password-repeat").hidden = !exporting;
  repeat.disabled = !exporting;
  repeat.required = exporting;
  password.autocomplete = exporting ? "new-password" : "current-password";
  showError(error);

  return new Promise((resolve) => {
    let answer = null;
    const close = () => prompt.close();
    const submit = (event) => {
      event.preventDefault();
      const issue = exporting ? validateBackupPassword(password.value, repeat.value) : "";
      if (issue) {
        showError(issue);
        return;
      }
      answer = password.value;
      close();
    };
    form.addEventListener("submit", submit);
    cancel.addEventListener("click", close);
    prompt.addEventListener("close", () => {
      form.removeEventListener("submit", submit);
      cancel.removeEventListener("click", close);
      form.reset();
      resolve(answer);
    }, { once: true });
    prompt.showModal();
  });
}

function navigate(target) {
  page = target;
  message();
  render();
}

function render() {
  byId("new-customer").hidden = page !== "customers" || selecting;
  for (const entry of actionButtons) {
    const current = entry.dataset.page === page || (page === "edit" && entry.dataset.page === "customers") ||
      (page === "detail" && entry.dataset.page === "reports");
    if (current) entry.setAttribute("aria-current", "page");
    else entry.removeAttribute("aria-current");
  }
  if (page === "customers") drawCustomers();
  else if (page === "edit") drawEditor();
  else if (page === "reports") drawReports();
  else if (page === "detail") drawDetail();
  else drawSettings();
}

function drawCustomers() {
  content.innerHTML = [
    '<div class="search-field"><label class="visually-hidden" for="search">搜索客户</label>',
    '<input id="search" type="search" enterkeyhint="search" placeholder="搜微信名、意向或备注" autocomplete="off" value="' + escape(query) + '"></div>',
    '<div class="toolbar"><div class="tabs" role="group" aria-label="筛选客户">',
    button("全部", "filter-customers", 'data-filter="all" aria-pressed="' + (customerFilter === "all") + '"'),
    button("VIP", "filter-customers", 'data-filter="vip" aria-pressed="' + (customerFilter === "vip") + '"'),
    button("普通", "filter-customers", 'data-filter="regular" aria-pressed="' + (customerFilter === "regular") + '"'),
    '</div>', button(selecting ? "取消多选" : "多选报备", "toggle-selection", state.customers.length ? "" : "disabled"),
    '</div>',
    selecting ? '<div class="toolbar">' +
      button("全选当前结果", "select-results", 'id="select-results"') + '</div>' : "",
    '<section id="customer-results" class="panel" aria-label="客户列表"></section>',
    selecting ? '<div class="toolbar fixed-actions"><p id="selected-count" aria-live="polite"></p>' +
      button("生成报备", "generate", 'id="generate" class="primary"') + '</div>' : ""
  ].join("");
  drawCustomerRows();
}

function matchesCustomerFilter(customer) {
  return customerFilter === "all" || customer.vip === (customerFilter === "vip");
}

function visibleCustomers() {
  const term = searchKey(query);
  return state.customers.filter((customer) =>
    matchesCustomerFilter(customer) &&
    [customer.nickname, customer.intent, customer.note].some((value) => searchKey(value).includes(term))
  );
}

function drawCustomerRows() {
  const target = byId("customer-results");
  if (!target) return;
  if (!state.customers.length) {
    target.innerHTML = '<div class="empty"><h2>还没有客户</h2><p class="muted">可以新增第一位客户，或导入已有的报备 TXT。</p></div>' +
      button("导入历史报备", "pick-txt");
    return;
  }
  const customers = visibleCustomers();
  const rows = customers.map((customer) => {
    const summary = '<span class="list-item"><span class="name">' + escape(customer.nickname) + '</span>' +
      (customer.vip ? '<span class="badge">VIP</span>' : '') +
      '<br><span class="muted">' + escape(customer.intent || "待补充意向") + '</span></span>';
    if (selecting) {
      return '<li><label class="pick">' + summary + '<input type="checkbox" data-select="' + escape(customer.id) +
        '" aria-label="选择 ' + escape(customer.nickname) + '" ' + (selected.has(customer.id) ? "checked" : "") + '></label></li>';
    }
    return '<li class="row">' + summary + button("查看", "edit", onId(customer.id) +
      ' aria-label="查看 ' + escape(customer.nickname) + '"') + '</li>';
  });
  target.innerHTML = '<p class="muted small" aria-live="polite">' + numberText(customers.length, "位客户") + '</p>' +
    (rows.length ? '<ul class="list">' + rows.join("") + '</ul>' : '<p class="empty">没有匹配的客户。</p>');
  updateSelectionCount(customers);
}

function updateSelectionCount(customers = visibleCustomers()) {
  if (!selecting) return;
  const visibleSelected = customers.filter(({ id }) => selected.has(id)).length;
  const chooseResults = byId("select-results");
  chooseResults.disabled = !customers.length;
  chooseResults.textContent = customers.length && visibleSelected === customers.length
    ? "取消全选当前结果" : "全选当前结果";
  const hiddenCount = selected.size - visibleSelected;
  byId("selected-count").textContent = "已选 " + numberText(selected.size, "位") +
    (hiddenCount ? "（含 " + numberText(hiddenCount, "位筛选外客户）") : "");
  byId("generate").disabled = !selected.size;
}

function drawEditor() {
  const customer = state.customers.find(({ id }) => id === editId);
  content.innerHTML = '<form class="panel" id="customer-form">' +
    '<h2>' + (customer ? "客户资料" : "新增客户") + '</h2>' +
    field("微信名", "nickname", customer?.nickname, "required maxlength=100") +
    field("客户意向", "intent", customer?.intent) +
    '<label class="field">内部备注<textarea name="note" rows="3">' + escape(customer?.note) + '</textarea></label>' +
    '<label class="check"><input name="vip" type="checkbox" ' + (customer?.vip ? "checked" : "") + '>标记为 VIP</label>' +
    '<div class="actions">' + button("返回", "go", 'data-page="customers"') +
    (customer ? button("生成报备", "generate-one", onId(customer.id)) : "") +
    '<button class="primary" type="submit">保存客户</button></div></form>';
  if (!customer) return;
  const reports = state.reports.filter((report) => report.customerId === customer.id);
  const history = sortedHistory(reports);
  content.insertAdjacentHTML("beforeend", '<section class="panel"><h2>过往报备</h2>' + historyList(history) + '</section>');
}

function statusName(status) {
  return { draft: "待报备", sent: "已报备", historical: "历史导入" }[status];
}

function sortedHistory(reports) {
  return reports.filter((report) => report.status !== "draft").sort((a, b) => dateKey(b).localeCompare(dateKey(a)));
}

function historyList(reports) {
  if (!reports.length) return '<p class="muted">暂无记录。</p>';
  return '<ul class="list">' + reports.map((report) =>
    '<li class="row"><span class="list-item"><span class="name">' + escape(report.nickname) +
    '</span><br><span class="muted">' + escape(report.reportDate) + ' · ' + statusName(report.status) +
    '</span></span>' + button("查看", "report-detail", onId(report.id) +
    ' aria-label="查看 ' + escape(report.nickname) + ' 的报备"') + '</li>'
  ).join("") + '</ul>';
}

function reportBatch(book, report) {
  if (!report) return null;
  const members = report.batchId ? book.reports.filter((entry) => entry.batchId === report.batchId) : [report];
  const position = members.findIndex(({ id }) => id === report.id);
  const start = Math.floor(position / REPORTS_PER_BATCH) * REPORTS_PER_BATCH;
  const end = Math.min(start + REPORTS_PER_BATCH, members.length);
  const pending = members.slice(start, end).filter((entry) => entry.status === "draft");
  return { members, start, end, pending };
}

function adjacentBatchIndex(book, batch, direction, pendingOnly = false) {
  const currentIds = new Set(batch.members.slice(batch.start, batch.end).map(({ id }) => id));
  const byId = new Map(book.reports.map((report) => [report.id, report]));
  for (let index = book.current + direction; index >= 0 && index < book.queue.length; index += direction) {
    const report = byId.get(book.queue[index]);
    if (report && !currentIds.has(report.id) && (!pendingOnly || report.status === "draft")) return index;
  }
  return -1;
}

function batchText(reports) {
  return reports.map(reportText).join("\n\n──────────\n\n");
}

function dateInputValue(date) {
  const match = date.match(/^(\d{4})(?:年|-)(\d{1,2})(?:月|-)(\d{1,2})[日号]?$/u);
  return match ? [match[1], match[2].padStart(2, "0"), match[3].padStart(2, "0")].join("-") : "";
}

function batchPanel(report, batch) {
  const { members, start, end, pending } = batch;
  const current = start / REPORTS_PER_BATCH + 1;
  const total = Math.ceil(members.length / REPORTS_PER_BATCH);
  const hasPrevious = adjacentBatchIndex(state, batch, -1) >= 0;
  const hasNext = adjacentBatchIndex(state, batch, 1) >= 0;
  const firstPending = members.find((entry) => entry.status === "draft");
  return '<section class="panel panel-highlight" aria-label="分批报备"><h2>第 ' + current +
    ' 批 / 共 ' + total + ' 批</h2><p class="muted count">第 ' + (start + 1) + '–' + end + ' 位 · ' +
    (pending.length ? numberText(pending.length, "条待报备") : "本批已报备") + '</p>' +
    (pending.length ? button("复制本批 " + numberText(pending.length, "条"), "copy-batch",
      'class="primary" data-count="' + pending.length + '"') : "") +
    (pending.length ? button("本批已发，标记报备", "mark-batch-sent", onId(report.id)) +
      '<label id="batch-copy-fallback" class="field" hidden>本批报备内容<textarea id="batch-preview" class="report-text" rows="10" readonly>' +
      escape(batchText(pending)) + '</textarea></label>' : "") +
    (hasPrevious || hasNext ? '<div class="toolbar">' +
      button("上一批", "previous-batch", hasPrevious ? "" : "disabled") +
      button("下一批", "next-batch", hasNext ? "" : "disabled") + '</div>' : "") +
    (firstPending ? '<details class="batch-date"><summary>统一改报备日期</summary>' +
      '<form id="batch-date-form" ' + onId(report.id) + '>' +
      field("报备日期", "reportDate", dateInputValue(firstPending.reportDate), 'type="date" required') +
      '<button type="submit">应用到本次待报备</button></form></details>' : "") +
    '</section>';
}

function drawReports() {
  content.innerHTML = '<div class="tabs" role="group" aria-label="报备筛选">' +
    button("当前队列", "report-queue", 'aria-pressed="' + (reportTab === "queue") + '"') +
    button("报备历史", "report-history", 'aria-pressed="' + (reportTab === "history") + '"') + '</div>';
  if (reportTab === "history") {
    const history = sortedHistory(state.reports);
    content.insertAdjacentHTML("beforeend", '<section class="panel"><h2>报备历史</h2>' +
      '<p class="muted">' + numberText(history.length, "条记录") + '</p>' + historyList(history.slice(0, historyLimit)) +
      (historyLimit < history.length ? button("加载更多", "more-history") : "") + '</section>');
    return;
  }
  const report = state.reports.find(({ id }) => id === state.queue[state.current]);
  if (!report) {
    content.insertAdjacentHTML("beforeend", '<section class="panel"><h2>暂无待报备客户</h2><p class="muted">从客户页打开一张客户卡片，或勾选多位客户生成报备。</p>' +
      button("查看客户", "go", 'data-page="customers" class="primary"') + '</section>');
    return;
  }
  content.insertAdjacentHTML("beforeend", batchPanel(report, reportBatch(state, report)));
}

function drawDetail() {
  const report = state.reports.find(({ id }) => id === detailId);
  if (!report) {
    content.innerHTML = '<p>找不到这条报备。</p>' + button("返回报备", "go", 'data-page="reports"');
    return;
  }
  content.innerHTML = '<section class="panel"><h2>' + escape(report.nickname) + '</h2><p class="muted">' +
    statusName(report.status) + '</p><label class="field">报备原文<textarea class="report-text" rows="10" readonly>' +
    escape(reportText(report)) + '</textarea></label><div class="actions">' +
    button("返回报备", "go", 'data-page="reports"') + '</div></section>';
}

function drawSettings() {
  const groups = duplicateGroups(state.customers);
  const duplicateRows = groups.map((group) =>
    '<li class="row"><span class="list-item"><span class="name">' + escape(group[0].nickname) +
    '</span><br><span class="muted">' + numberText(group.length, "张卡片") + '</span></span>' +
    button("确认同一人", "merge", onId(group[0].id) + ' aria-label="确认 ' +
      escape(group[0].nickname) + ' 是同一人"') + '</li>'
  );
  content.innerHTML = [
    '<section class="panel"><h2>导入和备份</h2><p class="muted">' + numberText(state.customers.length, "位客户") +
      ' · ' + numberText(state.reports.length, "条报备") + '</p><div class="toolbar">',
    button("导入报备 TXT", "pick-txt", 'class="primary"'),
    button("导出加密备份", "backup"), button("恢复备份", "pick-backup"), '</div></section>',
    '<section class="panel"><h2>同名客户</h2>',
    '<p class="muted">' + (groups.length ? "确认是同一人后再合并。合并会保留每次报备。" : "当前没有同名客户。") + '</p>',
    groups.length ? '<ul class="list">' + duplicateRows.join("") + '</ul>' : "", '</section>',
    '<form class="panel" id="template-form"><h2>报备模板</h2>',
    field("第一行", "first", templateFirstLine(state.template[0]), "maxlength=160"),
    field("报备标题", "heading", state.template[1], "maxlength=160"),
    field("默认事由", "reason", state.defaults.reason, "maxlength=160"),
    field("默认工作请求", "request", state.defaults.request, "maxlength=160"),
    '<div class="actions"><button class="primary" type="submit">保存模板</button></div></form>'
  ].join("");
}

async function createReports(ids) {
  const alreadyQueued = await write((draft) => {
    const chosen = new Set(ids);
    const customers = draft.customers.filter(({ id }) => chosen.has(id));
    if (customers.length !== chosen.size) throw new Error("客户列表已变化，请重新选择。");
    const pending = new Map(draft.reports.filter((report) => report.status === "draft").map((report) => [report.id, report]));
    const existing = draft.queue.filter((id) => pending.has(id));
    const queued = new Set(existing.map((id) => pending.get(id).customerId));
    const toAdd = customers.filter(({ id }) => !queued.has(id));
    const batchId = toAdd.length > 1 ? crypto.randomUUID() : "";
    const added = toAdd.map((customer) => newReport(customer, draft, batchId));
    draft.reports.push(...added);
    draft.queue = [...existing, ...added.map(({ id }) => id)];
    draft.current = added.length ? existing.length : Math.max(0, existing.findIndex((id) => chosen.has(pending.get(id).customerId)));
    return customers.length - added.length;
  });
  selected.clear();
  selecting = false;
  reportTab = "queue";
  navigate("reports");
  if (alreadyQueued) message(numberText(alreadyQueued, "位客户已有待报备，已沿用队列中的记录。"));
}

function collectCustomer(form) {
  const payload = new FormData(form);
  const nickname = payload.get("nickname").trim();
  if (!nickname) throw new Error("请填写微信名。");
  return {
    nickname, intent: payload.get("intent").trim(),
    note: payload.get("note").trim(), vip: payload.has("vip")
  };
}

async function saveCustomer(form, id) {
  const fields = collectCustomer(form);
  return write((draft) => {
    const existing = id && draft.customers.find((customer) => customer.id === id);
    if (id && !existing) throw new Error("这位客户已合并，请重新打开客户资料。");
    if (existing) {
      Object.assign(existing, fields);
      return existing.id;
    }
    const entry = newCustomer(fields);
    draft.customers.unshift(entry);
    return entry.id;
  });
}

async function copyBatch(count) {
  const preview = byId("batch-preview");
  if (!preview) return;
  const successMessage = "已复制 " + numberText(count, "条报备") + "，可以到微信粘贴。";
  try {
    await navigator.clipboard.writeText(preview.value);
    message(successMessage);
  } catch {
    byId("batch-copy-fallback").hidden = false;
    preview.focus();
    preview.select();
    let copied = false;
    try { copied = document.execCommand("copy"); } catch {}
    message(copied ? successMessage : "报备内容已选中，可长按或使用系统菜单复制。");
  }
}

async function importFile(file) {
  const records = parseReports(await file.text());
  const known = new Set(state.reports.map((report) => report.importKey));
  const incoming = records.filter((record) => !known.has(record.importKey)).length;
  if (!incoming) {
    message("这 " + numberText(records.length, "条报备") + "已经导入过了。");
    return;
  }
  const approved = await ask("导入历史报备", "读到 " + numberText(records.length, "条报备") +
    "，预计新增 " + numberText(incoming, "条") + "。导入后可在「同名客户」中确认重复卡片。", "确认导入");
  if (!approved) return;
  const added = await write((draft) => importReports(draft, records));
  navigate("settings");
  message("已导入 " + numberText(added, "条历史报备") + "。");
}

async function downloadBackup() {
  const password = await askBackupPassword("export");
  if (password === null) return;
  await pending;
  const current = await storage.read();
  message("正在加密备份…");
  const encrypted = await encryptBackup(makeBackup(current.state), password);
  const content = new Blob([JSON.stringify(encrypted)], { type: "application/json" });
  const url = URL.createObjectURL(content);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "客户本加密备份-" + today() + ".json";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  message("加密备份已生成，请到文件或下载列表查看。");
}

async function restoreFile(file) {
  let value;
  try {
    value = JSON.parse(await file.text());
  } catch {
    throw new Error("无法读取这份备份。请选择客户本导出的 JSON 文件。");
  }
  const envelope = readEncryptedEnvelope(value);
  if (envelope) {
    let error = "";
    for (;;) {
      const password = await askBackupPassword("restore", error);
      if (password === null) return;
      try {
        value = await decryptBackup(envelope, password);
        break;
      } catch (failure) {
        if (!(failure instanceof BackupUnlockError)) throw failure;
        error = failure.message;
      }
    }
  }
  const next = readBackup(value);
  const approved = await ask("恢复客户本备份", "备份包含 " + numberText(next.customers.length, "位客户") + "和 " +
    numberText(next.reports.length, "条报备") + "。恢复会替换手机里的当前数据。需要保留当前数据时，请先导出备份。", "恢复并替换");
  if (!approved) return;
  await write((draft) => Object.assign(draft, next));
  selected.clear();
  selecting = false;
  customerFilter = "all";
  query = "";
  navigate("settings");
  message("备份已恢复。");
}

content.addEventListener("input", (event) => {
  const input = event.target;
  if (input.id === "search") {
    query = input.value;
    drawCustomerRows();
  }
});

content.addEventListener("change", (event) => {
  const input = event.target;
  if (!input.dataset.select) return;
  if (input.checked) selected.add(input.dataset.select);
  else selected.delete(input.dataset.select);
  updateSelectionCount();
});

content.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  if (form.id === "customer-form") {
    run(async () => {
      const wasNew = !editId;
      await saveCustomer(form, editId);
      if (wasNew) {
        query = "";
        customerFilter = "all";
      }
      navigate("customers");
      message("客户资料已保存。");
    });
  } else if (form.id === "template-form") {
    run(async () => {
      const fields = new FormData(form);
      await write((draft) => {
        draft.template = [templateFirstLine(fields.get("first").trim()), fields.get("heading").trim()];
        draft.defaults = { reason: fields.get("reason").trim(), request: fields.get("request").trim() };
      });
      message("模板已保存，新生成的报备会采用这个模板。");
    });
  } else if (form.id === "batch-date-form") {
    run(async () => {
      const anchorId = form.dataset.id;
      const [year, month, day] = new FormData(form).get("reportDate").split("-");
      const reportDate = year + "年" + Number(month) + "月" + Number(day) + "日";
      const updated = await write((draft) => {
        const anchor = draft.reports.find(({ id }) => id === anchorId);
        const batch = reportBatch(draft, anchor);
        if (!batch) return 0;
        const pending = batch.members.filter((report) => report.status === "draft");
        for (const report of pending) report.reportDate = reportDate;
        return pending.length;
      });
      render();
      message("已将 " + numberText(updated, "条待报备的日期改为") + " " + reportDate + "。");
    });
  }
});

const routes = {
  go: (target) => navigate(target.dataset.page),
  new: () => { editId = ""; navigate("edit"); },
  edit: (target) => { editId = target.dataset.id; navigate("edit"); },
  "filter-customers": (target) => {
    customerFilter = target.dataset.filter;
    for (const customer of state.customers) {
      if (!matchesCustomerFilter(customer)) selected.delete(customer.id);
    }
    render();
  },
  "toggle-selection": () => {
    selecting = !selecting;
    if (!selecting) selected.clear();
    render();
  },
  "select-results": () => {
    const customers = visibleCustomers();
    const allSelected = customers.every(({ id }) => selected.has(id));
    for (const { id } of customers) {
      if (allSelected) selected.delete(id);
      else selected.add(id);
    }
    drawCustomerRows();
  },
  generate: () => run(() => createReports([...selected])),
  "generate-one": () => run(async () => {
    const id = await saveCustomer(byId("customer-form"), editId);
    await createReports([id]);
  }),
  "report-queue": () => { reportTab = "queue"; render(); },
  "report-history": () => { reportTab = "history"; render(); },
  "more-history": () => { historyLimit += 25; render(); },
  "report-detail": (target) => {
    detailId = target.dataset.id;
    reportTab = "history";
    navigate("detail");
  },
  "previous-batch": () => stepBatch(-1),
  "next-batch": () => stepBatch(1),
  "copy-batch": (target) => copyBatch(target.dataset.count),
  "mark-batch-sent": (target) => run(async () => {
    const anchorId = target.dataset.id;
    const anchor = state.reports.find(({ id }) => id === anchorId);
    const ids = new Set(reportBatch(state, anchor)?.pending.map(({ id }) => id));
    if (!ids.size) return;
    const count = numberText(ids.size, "条报备");
    const approved = await ask("标记本批已报备", "确认本批这 " + count + "都已发到微信？", "确认已发送");
    if (!approved) return;
    const marked = await write((draft) => {
      const sentAt = new Date().toISOString();
      const reports = draft.reports.filter((report) => ids.has(report.id) && report.status === "draft");
      for (const report of reports) {
        report.status = "sent";
        report.sentAt = sentAt;
      }
      const batch = reportBatch(draft, draft.reports.find(({ id }) => id === anchorId));
      if (batch) {
        const next = adjacentBatchIndex(draft, batch, 1, true);
        if (next >= 0) draft.current = next;
      }
      return reports.length;
    });
    render();
    message("已将 " + numberText(marked, "条报备") + "记入历史。");
  }),
  "pick-txt": () => byId("import-file").click(),
  "pick-backup": () => byId("backup-file").click(),
  backup: () => run(downloadBackup),
  merge: (target) => run(async () => {
    const group = duplicateGroups(state.customers).find((entries) => entries.some(({ id }) => id === target.dataset.id));
    if (!group) return;
    const details = group.map(({ intent }) => intent || "意向未填").join(" / ");
    const approved = await ask("合并「" + group[0].nickname + "」", "确认这 " + numberText(group.length, "张资料卡") +
      "都属于同一人后，再合并。各卡片意向为 " + details + "。", "确认是同一人");
    if (!approved) return;
    await write((draft) => mergeCustomers(draft, group[0].id));
    render();
    message("客户资料已合并，每次报备均已保留。");
  })
};

document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-action]");
  if (!target || target.disabled || !storage || busy) return;
  routes[target.dataset.action]?.(target);
});

function stepBatch(direction) {
  run(async () => {
    await write((draft) => {
      const report = draft.reports.find(({ id }) => id === draft.queue[draft.current]);
      const batch = reportBatch(draft, report);
      if (!batch) return;
      const next = adjacentBatchIndex(draft, batch, direction);
      if (next >= 0) draft.current = next;
    });
    message();
    render();
  });
}

for (const [id, handler] of [["import-file", importFile], ["backup-file", restoreFile]]) {
  byId(id).addEventListener("change", (event) => {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = "";
    if (file) run(() => handler(file));
  });
}

try {
  storage = await openStorage();
  state = (await storage.read()).state;
  document.querySelector(".navigation").hidden = false;
  if (state.queue.some((id) => state.reports.some((report) => report.id === id && report.status === "draft"))) page = "reports";
  render();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() =>
      message("离线准备未完成。联网重新打开后再试。", true));
  }
} catch {
  content.textContent = location.protocol === "file:" ?
    "请通过 HTTPS 或本机试用地址打开客户本。" : "无法打开手机存储。请在普通浏览模式打开，检查设备存储后重试。";
} finally {
  content.removeAttribute("aria-busy");
}
