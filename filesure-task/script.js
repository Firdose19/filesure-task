// 1. Find the parts of the page we want to change
const companyName = document.getElementById("company-name");
const statusText = document.getElementById("status");
const report = document.getElementById("report");
const fileInput = document.getElementById("file-input");

// 2. Show the company name and a note
function showCompany(data) {
  companyName.textContent = data.company || "Unnamed company";
  statusText.textContent = data.note || "";
  statusText.classList.remove("error");
  report.hidden = false;
}

// 3. Show a friendly error and hide any old results
function showError(message) {
  companyName.textContent = "Company story";
  statusText.textContent = message;
  statusText.classList.add("error");
  report.hidden = true;
}

// ---------- Step 4: clean the data ----------

// "29/10/2019" becomes "2019-10-29"
function fixDate(text) {
  if (text.includes("/")) {
    const [day, month, year] = text.split("/");
    return `${year}-${month}-${day}`;
  }
  return text;
}

// Change any amount into lakhs
function toLakhs(value, unit) {
  if (typeof value !== "number") return null;

  let lakhs = null;
  if (unit === "rupees") lakhs = value / 100000;
  if (unit === "lakhs") lakhs = value;
  if (unit === "crores") lakhs = value * 100;

  if (lakhs === null) return null;
  return Math.round(lakhs * 100) / 100; // keep 2 decimals
}

function cleanData(filings) {
  const notes = [];      // messages for the reader
  const seenIds = [];
  const otherFilings = [];
  const accounts = {};   // one entry for each financial year

  for (const original of filings) {
    // Skip broken entries
    if (!original || !original.id || !original.form || typeof original.filed !== "string") {
      notes.push("An incomplete entry was skipped.");
      continue;
    }

    // Skip repeated IDs
    if (seenIds.includes(original.id)) {
      notes.push(`Filing ${original.id} appeared more than once. We counted it once.`);
      continue;
    }
    seenIds.push(original.id);

    const item = { ...original }; // a copy, so the original stays as it was
    item.filed = fixDate(item.filed);
    if (item.filed !== original.filed) {
      notes.push(`Filing ${item.id}: we changed the date ${original.filed} to ${item.filed}.`);
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(item.filed)) {
      notes.push(`Filing ${item.id} has an unreadable date and was skipped.`);
      continue;
    }

    if (item.financial_year && startYearOf(item) === null) {
      notes.push(`Filing ${item.id} has an unreadable year and was skipped.`);
      continue;
    }

    if (item.form !== "Accounts") {
      otherFilings.push(item);
      continue;
    }

    if (!item.financial_year) {
      notes.push(`Accounts ${item.id} have no year and were skipped.`);
      continue;
    }

    // Our one assumption about a wrong unit
    if (item.id === "S1239" && item.unit === "lakhs" && item.revenue === 8.91) {
      item.unit = "crores";
      item.warning = "The file says ₹8.91 lakh. Nearby years are in crores, so we read it as ₹8.91 crore. This is our assumption, so please verify.";
      notes.push(`${item.financial_year}: ${item.warning}`);
    }

    item.revenue = toLakhs(item.revenue, item.unit);
    item.profit = toLakhs(item.profit, item.unit);
    if (item.revenue === null || item.profit === null) {
      notes.push(`${item.financial_year}: some amounts are missing or unclear.`);
    }

    // If a year has two accounts, keep the one filed later
    const old = accounts[item.financial_year];
    if (!old) {
      accounts[item.financial_year] = item;
      continue;
    }

    const newer = item.filed >= old.filed ? item : old;
    const older = newer === item ? old : item;
    newer.revised = true;
    accounts[item.financial_year] = newer;
    notes.push(
      `${item.financial_year}: two sets of accounts. We used the later one. ` +
      `Revenue (lakhs): ${older.revenue} → ${newer.revenue}. ` +
      `Profit (lakhs): ${older.profit} → ${newer.profit}.`
    );
  }

  // A loan cannot be repaid before it is registered
  for (const item of otherFilings) {
    if (item.form !== "Loan repaid") continue;

    const match = otherFilings.find(
      (loan) =>
        loan.form === "Loan registered" &&
        loan.lender === item.lender &&
        loan.amount_inr === item.amount_inr &&
        loan.filed <= item.filed
    );

    if (!match) {
      item.warning = "No earlier loan registration matches this repayment.";
      notes.push(`Filing ${item.id}: ${item.warning}`);
    }
  }

  notes.push("We converted all amounts to one unit before comparing them.");

  return { accounts: Object.values(accounts), otherFilings, notes };
}

// ---------- Step 5: group by year ----------

// 2019 becomes "2019-20"
function yearLabel(startYear) {
  const end = String(startYear + 1).slice(-2);
  return `${startYear}\u2011${end}`; // a hyphen that never breaks the line
}

// Which financial year (April to March) does a filing belong to?
// Returns the starting year as a number, or null if unclear.
function startYearOf(item) {
  let start;

  if (item.financial_year) {
    start = Number(String(item.financial_year).slice(0, 4));
  } else {
    const [year, month] = item.filed.split("-").map(Number);
    start = month >= 4 ? year : year - 1;
  }

  // Ignore impossible years
  return start >= 1900 && start <= 2100 ? start : null;
}

function groupByYear(accounts, otherFilings, notes) {
  const all = [...accounts, ...otherFilings];
  const years = all.map(startYearOf).filter((year) => year !== null);
  if (years.length === 0) return [];

  const first = Math.min(...years);
  const last = Math.max(...years);
  const groups = [];

  // Go through every year, so that missing years still appear
  for (let start = first; start <= last; start++) {
    const account = accounts.find((item) => startYearOf(item) === start);
    const events = otherFilings.filter((item) => startYearOf(item) === start);
    events.sort((a, b) => a.filed.localeCompare(b.filed));

    if (!account) {
      notes.push(`${yearLabel(start)}: no accounts in this data.`);
    }

    groups.push({ year: yearLabel(start), account, events });
  }

  return groups;
}

// ---------- Step 6: show the timeline and notes ----------

// 18.4 becomes "₹18.4 lakh", 638 becomes "₹6.38 crore"
function formatMoney(lakhs) {
  if (lakhs === null) return "not stated";
  const size = Math.abs(lakhs);
  if (size >= 100) return `₹${(size / 100).toFixed(2)} crore`;
  return `₹${size} lakh`;
}

// "2020-01-20" becomes "20 Jan 2020"
function formatDate(text) {
  const date = new Date(text);
  if (isNaN(date)) return text;
  return date.toLocaleDateString("en-IN", {
    day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
  });
}

// Turn one filing into a plain sentence
function describe(event) {
  const amount = typeof event.amount_inr === "number"
    ? formatMoney(event.amount_inr / 100000) : "an unstated amount";
  const lender = event.lender || "an unnamed lender";
  const name = event.name || "An unnamed person";

  if (event.form === "Incorporation") {
    const directors = Array.isArray(event.directors) ? event.directors.join(" and ") : "not stated";
    return `Company registered. Directors: ${directors}.`;
  }
  if (event.form === "Annual return") return `Annual return: ${event.shareholders ?? "unstated number of"} shareholders.`;
  if (event.form === "Share allotment") {
    const raised = typeof event.raised_inr === "number"
      ? formatMoney(event.raised_inr / 100000) : "an unstated amount";
    return `New shares issued, raising ${raised}.`;
  }
  if (event.form === "Loan registered") return `Loan of ${amount} from ${lender} registered.`;
  if (event.form === "Loan repaid") return `Loan of ${amount} from ${lender} marked as repaid.`;
  if (event.form === "Director left") return `${name} left as director.`;
  if (event.form === "Director joined") return `${name} joined as director.`;
  return `${event.form} filed.`;
}

// Make a new element with text. textContent keeps file text safe.
function addElement(parent, tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  parent.appendChild(element);
  return element;
}

function addCheckLink(parent) {
  const link = addElement(parent, "a", "Check this");
  link.href = "#about-data";
  link.className = "check";
}

function showTimeline(years) {
  const timeline = document.getElementById("timeline");
  timeline.textContent = ""; // clear old content

  // For long histories, fold away all but the latest 10 years
  const hiddenCount = years.length > 12 ? years.length - 10 : 0;
  let earlier = null;
  if (hiddenCount > 0) {
    earlier = addElement(timeline, "details", "");
    addElement(earlier, "summary", `Show ${hiddenCount} earlier years`);
  }

  for (const [index, group] of years.entries()) {
    const parent = index < hiddenCount ? earlier : timeline;
    const block = addElement(parent, "article", "");
    addElement(block, "h3", group.year);
    const account = group.account;

    if (account) {
      const word = account.profit < 0 ? "Loss" : "Profit";
      const line = addElement(block, "p",
        `Revenue ${formatMoney(account.revenue)}. ${word} ${formatMoney(account.profit)}.`);
      if (account.warning || account.revised) addCheckLink(line);
    } else {
      const line = addElement(block, "p", "No accounts for this year in this data.");
      line.className = "missing";
    }

    const list = addElement(block, "ul", "");
    for (const event of group.events) {
      const item = addElement(list, "li", `${describe(event)} (filed ${formatDate(event.filed)})`);
      if (event.warning) addCheckLink(item);
    }
  }
}

function showNotes(notes) {
  const list = document.getElementById("notes");
  list.textContent = "";
  for (const note of notes) {
    addElement(list, "li", note);
  }
}

// ---------- Step 7: summary and charts ----------

// Start with the first directors, then apply each change in date order
function currentDirectors(events) {
  let directors = [];
  const inOrder = [...events].sort((a, b) => a.filed.localeCompare(b.filed));

  for (const event of inOrder) {
    if (event.form === "Incorporation" && Array.isArray(event.directors)) {
      directors = [...event.directors];
    }
    if (event.form === "Director joined" && event.name) directors.push(event.name);
    if (event.form === "Director left") {
      directors = directors.filter((name) => name !== event.name);
    }
  }
  return directors;
}

function showSummary(years, events) {
  const summary = document.getElementById("summary");
  summary.textContent = "";

  const withAccounts = years.filter(
    (group) => group.account && group.account.revenue !== null
  );
  if (withAccounts.length === 0) {
    addElement(summary, "p", "No revenue figures to summarise.");
    return;
  }

  const first = withAccounts[0];
  const latest = withAccounts[withAccounts.length - 1];
  const losses = withAccounts
    .filter((group) => group.account.profit < 0)
    .map((group) => group.year);

  let story = `Revenue was ${formatMoney(latest.account.revenue)} in ${latest.year}`;
  if (first !== latest) {
    story += `, compared with ${formatMoney(first.account.revenue)} in ${first.year}`;
  }
  story += losses.length > 0
    ? `. The company made a loss in ${losses.join(" and ")}.`
    : ". No loss years appear in these accounts.";
  addElement(summary, "p", story).className = "story";

  // Warn the reader about things that affect the comparison
  const cautions = [];
  const registered = events.find((event) => event.form === "Incorporation");
  if (registered && yearLabel(startYearOf(registered)) === first.year &&
      !registered.filed.endsWith("-04-01")) {
    cautions.push(`${first.year} was a part year, as the company was registered on ${formatDate(registered.filed)}.`);
  }

  const missing = years.filter((group) => !group.account).map((group) => group.year);
  if (missing.length > 3) {
    cautions.push(`Accounts for ${missing.length} years are not in this data.`);
  } else if (missing.length > 0) {
    cautions.push(`Accounts for ${missing.join(" and ")} are not in this data.`);
  }
  if (cautions.length > 0) addElement(summary, "p", cautions.join(" "));

  const facts = addElement(summary, "div", "");
  facts.className = "facts";
  const word = latest.account.profit < 0 ? "loss" : "profit";
  const directors = currentDirectors(events);

  addFact(facts, `Revenue, ${latest.year}`, formatMoney(latest.account.revenue));
  addFact(facts, `${word === "loss" ? "Loss" : "Profit"}, ${latest.year}`, formatMoney(latest.account.profit));
  addFact(facts, "Directors", directors.join(", ") || "Not stated");
}

// A small label with its value under it
function addFact(parent, label, value) {
  const box = addElement(parent, "div", "");
  addElement(box, "span", label);
  addElement(box, "strong", value);
}

// Draw one chart. key is "revenue" or "profit".
function drawChart(parent, title, years, key) {
  addElement(parent, "h3", title);

  const sizes = years
    .filter((group) => group.account && group.account[key] !== null)
    .map((group) => Math.abs(group.account[key]));
  const biggest = Math.max(...sizes, 1);

  // For long histories, fold away all but the latest 10 years
  const hiddenCount = years.length > 12 ? years.length - 10 : 0;
  let earlier = null;
  if (hiddenCount > 0) {
    earlier = addElement(parent, "details", "");
    addElement(earlier, "summary", `Show ${hiddenCount} earlier years`);
  }

  for (const [index, group] of years.entries()) {
    const row = addElement(index < hiddenCount ? earlier : parent, "div", "");
    row.className = "row";
    addElement(row, "span", group.year);
    const track = addElement(row, "div", "");

    const value = group.account ? group.account[key] : null;
    if (value === null) {
      addElement(row, "span", "No data").className = "missing";
      continue;
    }

    const bar = addElement(track, "div", "");
    bar.className = value < 0 ? "bar loss" : "bar";
    bar.style.width = `${(Math.abs(value) / biggest) * 100}%`;

    const sign = value < 0 ? "−" : "";
    const mark = group.account.warning ? " *" : "";
    addElement(row, "span", sign + formatMoney(Math.abs(value)) + mark);
  }
}

function showCharts(years) {
  const charts = document.getElementById("charts");
  charts.textContent = "";
  drawChart(addElement(charts, "div", ""), "Revenue", years, "revenue");
  drawChart(addElement(charts, "div", ""), "Profit or loss", years, "profit");

  addElement(charts, "p",
    "Revenue and profit use different scales. Compare bar lengths only within the same chart.");

  if (years.some((group) => group.account && group.account.warning)) {
    addElement(charts, "p", "* Our reading of an unclear figure. See About this data.");
  }
}

// ---------- Step 9: read files and handle bad input ----------

// Turn the file's text into the page
function showData(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    showError("This file is not valid JSON. Check for a missing comma, quote or bracket.");
    return;
  }

  if (!data || !Array.isArray(data.filings)) {
    showError('This file needs a list called "filings".');
    return;
  }
  if (data.filings.length === 0) {
    showError("This file has no filings.");
    return;
  }

  const result = cleanData(data.filings);
  const years = groupByYear(result.accounts, result.otherFilings, result.notes);
  if (years.length === 0) {
    showError("No usable filings. Each one needs an id, a form and a filed date like 2020-01-31.");
    return;
  }

  const noReturn = years.filter(
    (group) => !group.events.some((event) => event.form === "Annual return")
  );
  if (noReturn.length > 6) {
    result.notes.push(
      `No annual return in this data for ${noReturn.length} years, ` +
      `between ${noReturn[0].year} and ${noReturn[noReturn.length - 1].year}.`
    );
  } else if (noReturn.length > 0) {
    const list = noReturn.map((group) => group.year).join(", ");
    result.notes.push(`No annual return in this data for: ${list}.`);
  }
  result.notes.push("Filings with no financial year are placed by the date filed, which may differ from when the event happened.");

  showCompany(data);
  showSummary(years, result.otherFilings);
  showCharts(years);
  showTimeline(years);
  showNotes(result.notes);
}

// Load our own file when the page opens
async function loadData() {
  try {
    const response = await fetch("filings.json");
    if (!response.ok) {
      throw new Error("File not found");
    }
    showData(await response.text());
  } catch (error) {
    console.log(error);
    showError("Could not load the filings. You can choose a file below.");
  }
}

// Load a file the visitor chooses
fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];
  if (!file) return;

  try {
    showData(await file.text());
  } catch (error) {
    console.log(error);
    showError("Something in this file could not be read.");
  }
  fileInput.value = ""; // so the same file can be chosen again
});

loadData();
