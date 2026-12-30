/**
 * YM Fundraising public API bridge.
 * Add to the EXISTING standalone viewer project; leave doGet and current
 * fundraising / DareChallenge functions unchanged.
 * Script property YM_PUBLIC_API_SECRET must match the YM Next.js server secret.
 */
function doPost(e) {
  const json = (ok,data,message) => ContentService.createTextOutput(
    JSON.stringify(ok ? {ok:true,data:data} : {ok:false,message:message})
  ).setMimeType(ContentService.MimeType.JSON);
  try {
    const contents = e && e.postData && e.postData.contents;
    if (typeof contents !== 'string' || contents.length > 8192) return json(false,null,'Invalid request.');
    const request = JSON.parse(contents);
    const secret = PropertiesService.getScriptProperties().getProperty('YM_PUBLIC_API_SECRET');
    if (!secret || secret.length < 32 || !ymApiSecretMatch_(String(request.token || ''),secret)) {
      return json(false,null,'Access denied.');
    }
    let data;
    switch (request.action) {
      case 'fundraising':
        data = ymApiFundraising_(getLiveFundraisingData());
        break;
      case 'dareConfig':
        if (typeof getDareChallengeConfig !== 'function') {
          data={amount:150,enabled:false}; break;
        }
        const config = getDareChallengeConfig();
        data={amount:config.amount,enabled:Boolean(config.enabled)};
        break;
      case 'dareBoard':
        if (typeof getDareBoardData !== 'function') {
          data={config:{amount:150,enabled:false},items:[],updatedAt:new Date().toISOString()};break;
        }
        const board = getDareBoardData();
        data={
          config:{amount:board.config.amount,enabled:Boolean(board.config.enabled)},
          items:board.items.map(d=>({
            id:d.id,date:d.date,dare:d.dare,target:d.target,amountLabel:d.amountLabel,
            status:d.status,paymentVerified:Boolean(d.paymentVerified),
            completed:Boolean(d.completed),videoUrl:d.completed?d.videoUrl:''
          })),
          updatedAt:board.updatedAt
        };
        break;
      case 'submitDare':
        if (typeof submitDareChallenge !== 'function') return json(false,null,'Dare donations are not open yet.');
        const p=request.payload||{};
        const receipt=submitDareChallenge({
          target:p.target,dare:p.dare,amount:p.amount,requestKey:p.requestKey
        });
        data={id:receipt.id,amount:receipt.amount,paymentUrl:receipt.paymentUrl};
        break;
      default: return json(false,null,'Unknown API operation.');
    }
    return json(true,data);
  } catch (error) {
    // Do not disclose spreadsheet IDs, implementation errors, or stack traces.
    const msg=String(error && error.message || '');
    const permitted=/^(Access denied\.|Invalid submission\.|Dare donations are not open yet\.|The donation amount changed\.|The challenge queue is busy\.|Many challenges are being submitted\.|Submission already exists\.|Your earlier request used a different donation amount\.|Dare must be between|Challenged person \/ team must be between|Enter a dare and the person or team)/;
    return json(false,null,permitted.test(msg)?msg:'The fundraising service could not complete the request. Contact the organizer.');
  }
}

function ymApiSecretMatch_(a,b) {
  if (a.length !== b.length) return false;
  let difference=0;
  for (let i=0;i<a.length;i++) difference|=a.charCodeAt(i)^b.charCodeAt(i);
  return difference===0;
}

function ymApiFundraising_(d) {
  // Public aggregate-only contract. Never forward complete donation rows.
  const ranks = list => (Array.isArray(list)?list:[]).map(x=>({rank:x.rank,name:x.name,amount:x.amount}));
  const channels = (Array.isArray(d.channels)?d.channels:[]).map(x=>({
    name:x.name,amount:x.amount,goal:x.goal,progress:x.progress
  }));
  const data={
    title:d.title,total:d.total,goal:d.goal,progress:d.progress,mode:d.mode,
    channels:channels,nn:ranks(d.nn),subregions:ranks(d.subregions),count:d.count,
    unassignedNN:d.unassignedNN,unassignedSR:d.unassignedSR,updatedAt:d.updatedAt
  };
  if (Array.isArray(d.recentDonations)) data.recentDonations=d.recentDonations.filter(x=>x&&x.id).map(x=>({
    id:x.id,amount:x.amount,nn:x.nn,sr:x.sr
  }));
  return data;
}
