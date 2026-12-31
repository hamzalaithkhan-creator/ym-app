/**
 * Add this NEW file to the existing fundraising Apps Script project.
 * Keep Code.gs, GameDashboard.html, LiveDashboard.gs and
 * DashboardDonationEvents.gs exactly as they are.
 * This adds authenticated, read-only summary, regional standings and daily-recap data.
 */
function doPost(e) {
  // Temporary schema probe: independent URL route; existing API authorization remains intact.
  if (typeof ymProbeRoute_ === 'function' && ymProbeRoute_(e)) return ymNizamProbeDoPost_(e);
  const json = (ok, data, message) => ContentService.createTextOutput(
    JSON.stringify(ok ? {ok: true, data: data} : {ok: false, message: message})
  ).setMimeType(ContentService.MimeType.JSON);

  try {
    const contents = e && e.postData && e.postData.contents;
    if (typeof contents !== 'string' || contents.length > 65536) {
      return json(false, null, 'Invalid request.');
    }
    const request = JSON.parse(contents);
    if (request && request.action === 'ingestNizamLines') {
      return typeof ymNizamIngestLines_ === 'function' ? ymNizamIngestLines_(request) : json(false,null,'Nizam import disabled.');
    }
    if (contents.length > 8192) return json(false,null,'Invalid request.');
    const secret = PropertiesService.getScriptProperties().getProperty('YM_PUBLIC_API_SECRET');
    if (!secret || secret.length < 32 || !ymApiSecretMatch_(String(request.token || ''), secret)) {
      return json(false, null, 'Access denied.');
    }
    if (request.action === 'fundraising') {
      // Reuse the existing live aggregation and donation-event logic, unchanged.
      const data = ymApiFundraising_(getLiveFundraisingData());
      // Keep national data available if the additional regional read fails.
      // This uses the full ledger, not the national top five or recent-event limit.
      try { data.regionalStandings = ymApiRegionalStandings_(); }
      catch (error) { data.regionalStandings = null; }
      return json(true, data);
    }
    if (request.action === 'dailyRecap') {
      return json(true, ymApiDailyRecap_());
    }
    return json(false, null, 'Unknown API operation.');
  } catch (error) {
    return json(false, null, 'The fundraising service could not complete the request. Contact the organizer.');
  }
}

function ymApiSecretMatch_(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

function ymApiFundraising_(d) {
  const ranks = list => (Array.isArray(list) ? list : []).map(x => ({
    rank: x.rank, name: x.name, amount: x.amount
  }));
  const channels = (Array.isArray(d.channels) ? d.channels : []).map(x => ({
    name: x.name, amount: x.amount, goal: x.goal, progress: x.progress
  }));
  const data = {
    title: d.title, total: d.total, goal: d.goal, progress: d.progress,
    mode: d.mode, channels: channels, nn: ranks(d.nn), subregions: ranks(d.subregions),
    count: d.count, unassignedNN: d.unassignedNN, unassignedSR: d.unassignedSR,
    updatedAt: d.updatedAt
  };
  if (Array.isArray(d.recentDonations)) {
    data.recentDonations = d.recentDonations.filter(x => x && x.id).map(x => ({
      id: x.id, amount: x.amount, nn: x.nn, sr: x.sr
    }));
  }
  return data;
}


/** Complete cross-tab of aggregate NN receipts by credited SR. A separate
 * read leaves the organizer's existing live aggregation and viewer untouched.
 */
function ymApiRegionalStandings_() {
  const id = PropertiesService.getScriptProperties().getProperty('YM_GAME_SPREADSHEET_ID');
  if (!id) throw new Error('Fundraising dashboard not configured.');
  const ss = SpreadsheetApp.openById(id);
  const settings = ss.getSheetByName('Settings');
  const ledger = ss.getSheetByName('Donations');
  if (!settings || !ledger) throw new Error('Fundraising sheets not available.');
  const n = ledger.getLastRow() - 1;
  const rows = n > 0 ? ledger.getRange(2, 3, n, 3).getValues() : [];
  return ymApiBuildRegionalStandings_(rows, settings.getRange('A18:C517').getDisplayValues());
}

/** C:E = amount, NN, SR. Resolve exactly as DashboardDonationEvents.gs does.
 * Conflicted NN mappings require an explicit SR; unassigned receipts are not
 * guessed. Zero-credit NNs in Settings and the app roster are also retained.
 */
function ymApiBuildRegionalStandings_(rows, mappingRows) {
  const trim = v => String(v == null ? '' : v).trim();
  const key = v => trim(v).toLowerCase();
  const nnNames = new Map(), srNames = new Map();
  mappingRows.forEach(row => {
    if (trim(row[0])) nnNames.set(key(row[0]), trim(row[0]));
    if (trim(row[2])) srNames.set(key(row[2]), trim(row[2]));
  });
  const canonical = (v, names) => names.get(key(v)) || trim(v);
  const assignments = new Map(), conflicts = new Set();
  mappingRows.forEach(row => {
    const nn = key(row[0]), sr = canonical(row[1], srNames);
    if (!nn || !sr || conflicts.has(nn)) return;
    if (assignments.has(nn) && key(assignments.get(nn)) !== key(sr)) {
      assignments.delete(nn); conflicts.add(nn);
    } else assignments.set(nn, sr);
  });
  const groups = new Map();
  function add(nn, sr, cents) {
    if (!nn || !sr) return;
    const k = JSON.stringify([key(sr), key(nn)]);
    if (!groups.has(k)) groups.set(k, {sr: sr, nn: nn, cents: 0});
    groups.get(k).cents += cents;
  }
  assignments.forEach((sr, nn) => add(nnNames.get(nn), sr, 0));
  rows.forEach(row => {
    const value = row[0];
    if (value == null || value === '' || typeof value === 'boolean' || value instanceof Date) return;
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) return;
    const cents = Math.round(numeric * 100);
    if (cents <= 0) return;
    const nn = canonical(row[1], nnNames);
    const sr = canonical(row[2], srNames) || assignments.get(key(nn)) || '';
    add(nn, sr, cents);
  });
  return Array.from(groups.values()).map(group => ({sr: group.sr, nn: group.nn, amount: group.cents / 100}));
}


/** Separate read action: never doubles the existing ten-second summary poll. */
function ymApiDailyRecap_() {
  const id = PropertiesService.getScriptProperties().getProperty('YM_GAME_SPREADSHEET_ID');
  if (!id) throw new Error('Fundraising dashboard not configured.');
  const ss = SpreadsheetApp.openById(id);
  const settings = ss.getSheetByName('Settings');
  const ledger = ss.getSheetByName('Donations');
  if (!settings || !ledger) throw new Error('Fundraising sheets not available.');
  const n = ledger.getLastRow() - 1;
  const rows = n > 0 ? ledger.getRange(2, 1, n, 5).getValues() : [];
  const mappingRows = settings.getRange('A18:C517').getDisplayValues();
  return ymApiBuildRecap_(Date.now(), settings.getRange('B2').getValue(), rows, mappingRows);
}

/**
 * Reconstruct the standings before and after the rolling 24-hour window from
 * receipt dates in column A. Use the same amounts, current canonical names,
 * explicit SR override and conflict handling as the existing dashboard.
 * This is not an audit history of edits to assignments, goal or receipt dates.
 * No raw receipt, timestamp, payment ID, note or donor data is returned.
 */
function ymApiBuildRecap_(now, goalValue, rows, mappingRows) {
  const start = now - 24 * 60 * 60 * 1000;
  const trim = value => String(value == null ? '' : value).trim();
  const key = value => trim(value).toLowerCase();
  const cents = value => {
    if (value == null || value === '' || typeof value === 'boolean' || value instanceof Date) return 0;
    const numeric = Number(value);
    return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric * 100) : 0;
  };
  const dollars = value => value / 100;
  const dateValue = value => {
    if (value instanceof Date) return value.getTime();
    // Do not guess ambiguous text dates or numeric spreadsheet serial dates.
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return Date.parse(value);
    return NaN;
  };

  const nnCanonical = new Map(), srCanonical = new Map();
  mappingRows.forEach(row => {
    if (trim(row[0])) nnCanonical.set(key(row[0]), trim(row[0]));
    if (trim(row[2])) srCanonical.set(key(row[2]), trim(row[2]));
  });
  const canonical = (value, names) => names.get(key(value)) || trim(value);
  const assignments = new Map(), conflicts = new Set();
  mappingRows.forEach(row => {
    const nn = key(row[0]), sr = canonical(row[1], srCanonical);
    if (!nn || !sr || conflicts.has(nn)) return;
    if (assignments.has(nn) && key(assignments.get(nn)) !== key(sr)) {
      assignments.delete(nn);
      conflicts.add(nn);
    } else {
      assignments.set(nn, sr);
    }
  });

  const nn = new Map(), sr = new Map();
  let all = 0, previous = 0, recent = 0, count = 0, undatedCount = 0;
  let unassignedNN = 0, unassignedSR = 0;

  function add(map, name, amount, before, inWindow) {
    if (!name) return false;
    const k = key(name);
    if (!map.has(k)) map.set(k, {name: name, current: 0, previous: 0, raised: 0});
    const entry = map.get(k);
    entry.current += amount;
    if (before) entry.previous += amount;
    if (inWindow) entry.raised += amount;
    return true;
  }

  rows.forEach(row => {
    const amount = cents(row[2]);
    if (amount <= 0) return;
    const timestamp = dateValue(row[0]);
    const known = Number.isFinite(timestamp) && timestamp <= now;
    const before = known && timestamp <= start;
    const inWindow = known && timestamp > start;
    all += amount;
    if (!known) undatedCount++;
    if (before) previous += amount;
    if (inWindow) { recent += amount; count++; }

    const nnName = canonical(row[3], nnCanonical);
    const srName = canonical(row[4], srCanonical) || assignments.get(key(nnName)) || '';
    if (!add(nn, nnName, amount, before, inWindow) && inWindow) unassignedNN += amount;
    if (!add(sr, srName, amount, before, inWindow) && inWindow) unassignedSR += amount;
  });

  const historyAvailable = undatedCount === 0;
  function summarize(map) {
    const entries = Array.from(map.entries());
    const ordered = field => entries.filter(([, entry]) => entry[field] > 0)
      .sort((a,b) => b[1][field] - a[1][field] || a[1].name.localeCompare(b[1].name));
    const beforeRanks = new Map(ordered('previous').map(([k], i) => [k, i + 1]));
    const updates = ordered('current').map(([k, entry], i) => ({
      rank: i + 1,
      previousRank: historyAvailable ? (beforeRanks.get(k) || null) : null,
      name: entry.name,
      raised: dollars(entry.raised),
      total: dollars(entry.current)
    })).filter(entry => entry.rank <= 5 || entry.raised > 0 ||
      (historyAvailable && entry.previousRank !== entry.rank));
    return {items: updates.slice(0, 500), omitted: Math.max(0, updates.length - 500)};
  }

  const nnUpdates = summarize(nn), srUpdates = summarize(sr);
  return {
    start: new Date(start).toISOString(), end: new Date(now).toISOString(),
    raised: dollars(recent), count: count, goal: dollars(cents(goalValue)),
    currentTotal: dollars(all), previousTotal: historyAvailable ? dollars(previous) : null,
    undatedCount: undatedCount,
    unassignedNN: dollars(unassignedNN), unassignedSR: dollars(unassignedSR),
    nn: nnUpdates.items, subregions: srUpdates.items,
    nnOmitted: nnUpdates.omitted, srOmitted: srUpdates.omitted
  };
}
