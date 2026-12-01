export const REPORT_FIELDS = [
  ["reason", "事由"], ["nickname", "微信名"], ["visit", "来店时间"],
  ["intent", "客户意向"], ["request", "工作请求"], ["reportDate", "报备时间"]
];

const DEFAULT_TEMPLATE = ["", "【门店】电销备忘录"];
const isSenderLine = (line) => /^[·•]\s*A\s+\S/iu.test(line.trim());

export function templateFirstLine(line) {
  return isSenderLine(line) ? "" : line;
}

export function emptyState() {
  return {
    customers: [], reports: [], queue: [], current: 0,
    template: [...DEFAULT_TEMPLATE], defaults: { reason: "顾客到店报备", request: "" }
  };
}

export function today() {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "numeric", day: "numeric"
  }).formatToParts();
  const date = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return date.year + "年" + date.month + "月" + date.day + "日";
}

const localDate = (value) => {
  const match = /^\d{4}年\d{1,2}月\d{1,2}[日号]$/.test(value);
  return match ? value.replace(/号$/, "日") : value;
};

export function newCustomer(fields) {
  return { id: crypto.randomUUID(), nickname: "", intent: "", note: "", vip: false, ...fields };
}

export function newReport(customer, state, batchId = "") {
  return {
    id: crypto.randomUUID(), customerId: customer.id, nickname: customer.nickname,
    reason: state.defaults.reason, visit: "", intent: customer.intent, request: state.defaults.request,
    reportDate: today(), template: [templateFirstLine(state.template[0]), state.template[1]],
    status: "draft", sentAt: "", importKey: "", rawText: "",
    ...(batchId ? { batchId } : {})
  };
}

export function reportText(report) {
  if (report.rawText) {
    const lines = report.rawText.trimStart().split(/\r?\n/);
    return isSenderLine(lines[0]) ? lines.slice(1).join("\n").trimStart() : report.rawText;
  }
  const items = [
    templateFirstLine(report.template[0]), "", report.template[1],
    "事由：" + report.reason, "微信名：" + report.nickname, "来店时间：" + report.visit,
    "客户意向：" + report.intent, "工作请求：" + report.request, "", "报备时间：" + report.reportDate
  ];
  return items.join("\n").trim();
}

export const nicknameKey = (value) => value.normalize("NFKC").trim().toLowerCase();
export const searchKey = (value) => nicknameKey(value).replace(/\s+/gu, "");

export function duplicateGroups(customers) {
  const groups = new Map();
  for (const customer of customers) {
    const key = nicknameKey(customer.nickname);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(customer);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

export function parseReports(text) {
  const headers = [];
  const records = [];
  const occurrences = new Map();
  let record = null;
  let template = null;
  let start = 0;
  let end = 0;
  const lines = text.split(/\r?\n/);
  const finish = (line) => {
    if (!record) return;
    const missing = REPORT_FIELDS.filter(([key]) => !(key in record)).map(([, label]) => label);
    if (missing.length || !record.nickname) {
      throw new Error("第 " + line + " 行附近的报备资料不完整。请检查微信名及字段：" + missing.join("、"));
    }
    const key = JSON.stringify(REPORT_FIELDS.map(([field]) => record[field]));
    const number = (occurrences.get(key) || 0) + 1;
    occurrences.set(key, number);
    records.push({
      ...record, template: [...template], importKey: JSON.stringify([key, number]),
      rawText: lines.slice(start, end + 1).join("\n").trim()
    });
  };
  const matchField = /^([\p{Script=Han}]+)\s*[:：]\s*(.*)$/u;
  const keys = new Map(REPORT_FIELDS.map(([key, label]) => [label, key]));
  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(matchField);
    const key = match && keys.get(match[1]);
    if (key === "reason") {
      finish(index + 1);
      const headings = headers.slice(-2);
      const title = headings.at(-1);
      if (title && /^【[^】]+】/u.test(title.line) &&
          (headings.length === 1 || headers.some(({ line }) => isSenderLine(line)))) {
        start = title.index;
        template = ["", title.line];
      } else {
        start = headings.length === 2 ? headings[0].index : index;
        template = headings.length === 2
          ? [templateFirstLine(headings[0].line), headings[1].line]
          : [...DEFAULT_TEMPLATE];
      }
      end = index;
      headers.length = 0;
      record = { reason: match[2] };
      continue;
    }
    if (!key) {
      headers.push({ line, index });
      continue;
    }
    if (!record || key in record) throw new Error("第 " + (index + 1) + " 行的「" + match[1] + "」位置不正确。");
    record[key] = match[2];
    end = index;
  }
  finish(lines.length);
  if (!records.length) throw new Error("没有读到报备。请选择手机排版版 TXT。");
  return records;
}

export function importReports(state, records) {
  const known = new Set(state.reports.map((report) => report.importKey).filter(Boolean));
  const wasEmpty = !state.customers.length;
  let added = 0;
  for (const entry of records) {
    if (known.has(entry.importKey)) continue;
    const customer = newCustomer({ nickname: entry.nickname, intent: entry.intent });
    state.customers.push(customer);
    state.reports.push({
      ...entry, id: crypto.randomUUID(), customerId: customer.id, status: "historical", sentAt: ""
    });
    known.add(entry.importKey);
    added += 1;
  }
  if (wasEmpty && added) {
    state.template = [...records[0].template];
    const commonValue = (field) => {
      const values = new Set(records.map((record) => record[field]));
      return values.size === 1 ? values.values().next().value : "";
    };
    state.defaults.reason = commonValue("reason") || state.defaults.reason;
    state.defaults.request = commonValue("request");
  }
  return added;
}

export function mergeCustomers(state, keptId) {
  const kept = state.customers.find((customer) => customer.id === keptId);
  if (!kept) throw new Error("找不到要保留的客户。");
  const others = state.customers.filter((customer) => customer.id !== keptId && nicknameKey(customer.nickname) === nicknameKey(kept.nickname));
  if (!others.length) return;
  const merged = new Set(others.map(({ id }) => id));
  const combined = (field) => [...new Set([kept, ...others].map((customer) => customer[field]).filter(Boolean))].join("；");
  kept.intent = combined("intent");
  kept.note = combined("note");
  kept.vip = kept.vip || others.some((customer) => customer.vip);
  for (const report of state.reports) {
    if (merged.has(report.customerId)) report.customerId = keptId;
  }
  state.customers = state.customers.filter((customer) => !merged.has(customer.id));
}

export const dateKey = (report) => {
  const match = localDate(report.reportDate).match(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/);
  return match ? match[1] + "-" + match[2].padStart(2, "0") + "-" + match[3].padStart(2, "0") : report.reportDate;
};

export function makeBackup(state) {
  return { format: "customer-book", version: 1, exportedAt: new Date().toISOString(), data: state };
}

export function readBackup(value) {
  const invalid = () => { throw new Error("这不是可恢复的客户本备份，或文件已经损坏。"); };
  const text = (field) => typeof field === "string" ? field : invalid();
  const mapArray = (array, fn) => Array.isArray(array) ? array.map(fn) : invalid();
  const template = (field) => Array.isArray(field) && field.length === 2 ? field.map(text) : invalid();
  if (value?.format !== "customer-book" || value.version !== 1 || !value.data) invalid();
  const input = value.data;
  const customers = mapArray(input.customers, (c) => {
    if (!c || typeof c.vip !== "boolean") invalid();
    return { id: text(c.id), nickname: text(c.nickname), intent: text(c.intent), note: text(c.note), vip: c.vip };
  });
  const customerIds = new Set(customers.map(({ id }) => id));
  if (customerIds.size !== customers.length || customers.some(({ id, nickname }) => !id || !nickname.trim())) invalid();
  const reports = mapArray(input.reports, (r) => {
    if (!r || !customerIds.has(r.customerId) || !["draft", "historical", "sent"].includes(r.status)) invalid();
    const fields = Object.fromEntries(REPORT_FIELDS.map(([key]) => [key, text(r[key])]));
    return {
      ...fields, id: text(r.id), customerId: r.customerId, status: r.status, template: template(r.template),
      sentAt: text(r.sentAt), importKey: text(r.importKey), rawText: text(r.rawText ?? ""),
      ...(r.batchId === undefined ? {} : { batchId: text(r.batchId) })
    };
  });
  const reportIds = new Set(reports.map(({ id }) => id));
  if (reportIds.size !== reports.length || reportIds.has("")) invalid();
  const reportById = new Map(reports.map((r) => [r.id, r]));
  const queue = mapArray(input.queue, (id) => {
    if (!reportById.has(id) || reportById.get(id).status === "historical") invalid();
    return id;
  });
  if (new Set(queue).size !== queue.length || !Number.isInteger(input.current) ||
      input.current < 0 || input.current > Math.max(0, queue.length - 1) || !input.defaults) invalid();
  return {
    customers, reports, queue, current: input.current, template: template(input.template),
    defaults: { reason: text(input.defaults.reason), request: text(input.defaults.request) }
  };
}

export async function openStorage() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("customer-book-local", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("books");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  function transact(update) {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("books", update ? "readwrite" : "readonly");
      const store = transaction.objectStore("books");
      const request = store.get("main");
      let state;
      let result;
      let failure;
      request.onsuccess = () => {
        state = request.result || emptyState();
        if (!update) return;
        try {
          result = update(state);
          store.put(state, "main");
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => resolve({ state, result });
      transaction.onabort = () => reject(failure || transaction.error || new Error("写入失败"));
    });
  }
  return { read: () => transact(), update: transact };
}
