/**
 * Add this NEW file to the existing fundraising Apps Script project.
 * Keep Code.gs, GameDashboard.html, LiveDashboard.gs and
 * DashboardDonationEvents.gs exactly as they are.
 * This adds a single authenticated, read-only API action.
 */
function doPost(e) {
  const json = (ok, data, message) => ContentService.createTextOutput(
    JSON.stringify(ok ? {ok: true, data: data} : {ok: false, message: message})
  ).setMimeType(ContentService.MimeType.JSON);

  try {
    const contents = e && e.postData && e.postData.contents;
    if (typeof contents !== 'string' || contents.length > 8192) {
      return json(false, null, 'Invalid request.');
    }
    const request = JSON.parse(contents);
    const secret = PropertiesService.getScriptProperties().getProperty('YM_PUBLIC_API_SECRET');
    if (!secret || secret.length < 32 || !ymApiSecretMatch_(String(request.token || ''), secret)) {
      return json(false, null, 'Access denied.');
    }
    if (request.action !== 'fundraising') {
      return json(false, null, 'Unknown API operation.');
    }

    // Reuse the existing live aggregation and donation-event logic, unchanged.
    return json(true, ymApiFundraising_(getLiveFundraisingData()));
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
