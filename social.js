// social.js - التفاعل بين سكان المدينة: أوامر التعليقات والأحداث والأهداف الجماعية
// كل الأرصدة الاجتماعية تُحسب هنا في الخادم (db.social) ولا يثق بما يرسله الزائر.
'use strict';

const CFG = {
  gift: { amount: 10, perDay: 3 },
  visit: { reward: 5, perDay: 3, friendsAt: 3 },
  fire: { need: 5, minutes: 15, grace: 5, reward: 25, everyHours: 6 },
  police: { need: 3, minutes: 30, grace: 5, reward: 25, chiefReward: 10, loss: 10, perDay: 3 },
  salary: 15,
  donate: { def: 10, perDay: 50 },
  daily: { step: 2, max: 7 },
  eidGift: 50
};
const PROJECTS = [
  { id: 'mosque', name: 'مسجد الحي', goal: 500 },
  { id: 'clock', name: 'برج الساعة', goal: 500 },
  { id: 'fountain', name: 'النافورة الكبرى', goal: 400 },
  { id: 'statue', name: 'تمثال المدينة', goal: 600 }
];
const JOBS = { طبيب: 'طبيب', طبيبه: 'طبيب', شرطي: 'شرطي', شرطيه: 'شرطي', خباز: 'خباز', خبازه: 'خباز', معلم: 'معلم', معلمه: 'معلم', اطفائي: 'إطفائي' };

const THIEVES = ['أبو الليل', 'الزئبق', 'خفيف اليد', 'أبو كيس', 'الظل', 'فرّار'];

const DAY = 864e5;
const dayStr = (t) => new Date(t).toISOString().slice(0, 10);
const monthStr = (t) => dayStr(t).slice(0, 7);
const weekStr = (t) => {
  const d = Date.parse(dayStr(t) + 'T00:00:00Z');
  return dayStr(d - ((new Date(d).getUTCDay() + 6) % 7) * DAY);
};

// توحيد الكتابة العربية: حذف التشكيل وتوحيد الهمزات والتاء المربوطة والأرقام
const clean = (t) => String(t || '')
  .replace(/[ً-ٰٟـ]/g, '')
  .replace(/[أإآ]/g, 'ا')
  .replace(/ة/g, 'ه')
  .replace(/ى/g, 'ي')
  .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660))
  .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0))
  .trim()
  .toLowerCase();

const userRe = '@([a-z0-9._]+)';
function parseCommand(text) {
  const t = clean(text);
  let m;
  if ((m = t.match(new RegExp('^(?:هديه|اهداء)\\s*' + userRe)))) return { c: 'gift', to: m[1] };
  if ((m = t.match(new RegExp('^(?:زياره|ازور)\\s*' + userRe)))) return { c: 'visit', to: m[1] };
  if ((m = t.match(new RegExp('^(?:رشح|ارشح|صوت)\\s*' + userRe)))) return { c: 'vote', to: m[1] };
  if (/^(اطفاء|اطفا|طفي)(?![\p{L}])/u.test(t)) return { c: 'fire' };
  if ((m = t.match(/^(?:وظيفه|مهنه)\s+(?:ال)?(\S+)/)) && JOBS[m[1]]) return { c: 'job', job: JOBS[m[1]] };
  if (/^(قبض|اقبض)(?![\p{L}])/u.test(t)) return { c: 'arrest' };
  if (/^استنفار(?![\p{L}])/u.test(t)) return { c: 'alert' };
  if (/^تمرين(?![\p{L}])/u.test(t)) return { c: 'train' };
  if (/^(دراسه|ادرس)(?![\p{L}])/u.test(t)) return { c: 'study' };
  if ((m = t.match(/^(?:تبرع|اتبرع)(?![\p{L}])\s*(\d+)?/u))) return { c: 'donate', n: m[1] ? +m[1] : CFG.donate.def };
  if ((m = t.match(/^(?:ابني|اختار)\s+(.+)/))) {
    const p = PROJECTS.find((x) => m[1].includes(clean(x.name).split(' ')[0]));
    if (p) return { c: 'choose', id: p.id };
  }
  return null;
}

// المناسبات حسب تقويم أم القرى (قد يختلف يوماً عن الرؤية المحلية: للمدير تغييرها يدوياً)
let hijriFmt = null;
function seasonOf(t) {
  try {
    hijriFmt = hijriFmt || new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { month: 'numeric', day: 'numeric', timeZone: 'Asia/Baghdad' });
    const p = {};
    hijriFmt.formatToParts(new Date(t)).forEach((x) => { p[x.type] = +x.value; });
    if (p.month === 9) return 'ramadan';
    if ((p.month === 10 && p.day <= 3) || (p.month === 12 && p.day >= 10 && p.day <= 13)) return 'eid';
  } catch (e) {}
  return '';
}

module.exports = function createSocial(db, hooks) {
  // hooks: districtOf(plotKey), freePlot(plots), funds(u), questInfo(v), save()
  const S = db.social = Object.assign({
    startedAt: Date.now(), users: {}, pairs: {}, feed: [], seq: 0,
    fire: null, lastFire: Date.now(), firesOut: 0,
    project: null, projectIdx: 0, landmarks: [],
    weeks: {}, votes: {}, mayorChoice: '', seasonForce: '', autoFire: true,
    milestone: null, fireworksUntil: 0
  }, db.social || {});

  const U = (u) => S.users[u] || (S.users[u] = { bal: 0, skillT: 0, skillS: 0, job: '', day: '', used: {} });
  const week = (t) => {
    const k = weekStr(t);
    if (!S.weeks[k]) {
      S.weeks[k] = { act: {}, dist: {}, gen: {}, fires: 0 };
      Object.keys(S.weeks).sort().slice(0, -4).forEach((x) => delete S.weeks[x]);
    }
    return S.weeks[k];
  };
  const plotOf = (u) => {
    const plots = (db.layout && db.layout.plots) || {};
    return Object.keys(plots).find((k) => plots[k].owner === u || (plots[k].extra || []).includes(u)) || '';
  };
  const post = (type, msg, extra) => {
    S.feed.push(Object.assign({ id: ++S.seq, t: Date.now(), type, msg }, extra || {}));
    if (S.feed.length > 40) S.feed.splice(0, S.feed.length - 40);
  };
  const add = (map, k, n) => { map[k] = (map[k] || 0) + n; };

  function newProject(id) {
    const p = PROJECTS.find((x) => x.id === id) || PROJECTS[S.projectIdx % PROJECTS.length];
    S.projectIdx++;
    S.project = { id: p.id, name: p.name, goal: p.goal, got: 0, donors: {} };
  }
  if (!S.project) newProject();
  hooks.save(); // يثبّت تاريخ البدء حتى لا يتغير بعد إعادة التشغيل

  function season(now) {
    if (S.seasonForce === 'off') return '';
    return S.seasonForce || seasonOf(now);
  }

  function mayor(now) {
    const d = new Date(now);
    const prev = monthStr(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
    const counts = {};
    Object.values(S.votes[prev] || {}).forEach((u) => add(counts, u, 1));
    const best = Object.keys(counts).filter((u) => db.villagers[u]).sort((a, b) => counts[b] - counts[a] || (a < b ? -1 : 1))[0];
    return best ? { username: best, votes: counts[best] } : null;
  }

  function startFire(now) {
    if (S.fire) return false;
    const owners = Object.keys(db.villagers).filter((u) => plotOf(u));
    if (!owners.length) return false;
    const u = owners[Math.floor(Math.random() * owners.length)];
    S.fire = { owner: u, plot: plotOf(u), start: now, end: now + CFG.fire.minutes * 60000, helpers: {}, need: CFG.fire.need };
    S.lastFire = now;
    post('fire', '🔥 حريق في بيت @' + u + '! اكتبوا "إطفاء" خلال ' + CFG.fire.minutes + ' دقيقة', { to: u });
    return true;
  }

  function finishFire(ok) {
    const f = S.fire;
    if (!f) return;
    S.fire = null;
    if (!ok) return post('fire', '💨 انتهى حريق بيت @' + f.owner + ' دون عدد كافٍ من المتطوعين', { to: f.owner });
    Object.keys(f.helpers).forEach((u) => { U(u).bal += CFG.fire.reward; });
    S.firesOut++;
    week(Date.now()).fires++;
    post('fireout', '🚒 أُطفئ حريق بيت @' + f.owner + '! كل متطوع كسب ' + CFG.fire.reward + ' 🪙', { to: f.owner });
  }

  // ===== الشرطة واللصوص =====
  // تُقرأ عبر دالة حتى تبقى سليمة بعد استعادة نسخة احتياطية قديمة لا تحوي الشرطة
  const police = () => S.police || (S.police = { chief: '', thief: null, auto: true, perDay: CFG.police.perDay, last: Date.now(), day: '', count: 0, caught: 0, jail: [] });
  const isOfficer = (u) => u === police().chief || !!(S.users[u] && S.users[u].job === 'شرطي');
  const officers = () => Object.keys(db.villagers).filter(isOfficer);

  function startTheft(now) {
    const P = police();
    if (P.thief) return false;
    const owners = Object.keys(db.villagers).filter((u) => plotOf(u));
    if (!owners.length) return false;
    const u = owners[Math.floor(Math.random() * owners.length)];
    const name = THIEVES[Math.floor(Math.random() * THIEVES.length)];
    // إن كان عدد الشرطة قليلاً يكفي من هو موجود منهم
    const need = Math.max(1, Math.min(CFG.police.need, officers().length));
    P.thief = { name, owner: u, plot: plotOf(u), start: now, end: now + CFG.police.minutes * 60000, helpers: {}, need };
    P.last = now;
    post('theft', '🚨 اللص "' + name + '" يسرق بيت @' + u + '! أيها الشرطة اكتبوا "قبض" خلال ' + CFG.police.minutes + ' دقيقة', { to: u });
    return true;
  }

  function finishTheft(ok) {
    const P = police();
    const th = P.thief;
    if (!th) return;
    P.thief = null;
    if (!ok) {
      const o = U(th.owner);
      const lost = Math.min(CFG.police.loss, Math.max(0, o.bal));
      o.bal -= lost;
      return post('escape', '🏃 هرب اللص "' + th.name + '" من بيت @' + th.owner + (lost ? ' ومعه ' + lost + ' 🪙' : ''), { to: th.owner, plot: th.plot });
    }
    Object.keys(th.helpers).forEach((u) => { U(u).bal += CFG.police.reward; });
    if (P.chief && db.villagers[P.chief]) U(P.chief).bal += CFG.police.chiefReward;
    P.caught++;
    // نقطة لكل شرطي شارك في القبض، تُحسب أسبوعياً
    const w = week(Date.now());
    w.cops = w.cops || {};
    Object.keys(th.helpers).forEach((u) => add(w.cops, u, 1));
    P.jail.push({ name: th.name, at: Date.now() });
    if (P.jail.length > 5) P.jail.shift();
    post('arrest', '🚓 قبضت الشرطة على "' + th.name + '"! كل شرطي مشارك كسب ' + CFG.police.reward + ' 🪙', { to: th.owner, plot: th.plot });
  }

  const checkArrest = () => {
    const th = police().thief;
    if (th && Object.keys(th.helpers).length >= th.need) finishTheft(true);
  };

  // يُستدعى لكل تعليق جديد (غير مكرر)
  function onComment(v, at, text) {
    const u = v.username;
    if (at < S.startedAt - 60000) return;
    const me = U(u);
    const today = dayStr(at);
    const w = week(at);
    add(w.act, u, 1);
    const pk = plotOf(u);
    if (pk) add(w.dist, hooks.districtOf(pk), 1);

    // أول تعليق في اليوم: مكافأة متصاعدة + راتب الوظيفة
    if (today > me.day) {
      me.day = today;
      me.used = {};
      let run = 0;
      for (let t = Date.parse(today + 'T00:00:00Z'); v.days && v.days[dayStr(t)]; t -= DAY) run++;
      me.bal += Math.min(Math.max(run, 1), CFG.daily.max) * CFG.daily.step;
      if (me.job) me.bal += CFG.salary;
    }
    if (season(at) === 'eid' && me.eid !== today.slice(0, 4) + '-' + today.slice(5, 7)) {
      me.eid = today.slice(0, 7);
      me.bal += CFG.eidGift;
      post('eid', '🎁 عيدية ' + CFG.eidGift + ' 🪙 لـ @' + u, { to: u });
    }

    const cmd = parseCommand(text);
    if (!cmd) return;
    // الحدود اليومية تُحتسب على يوم المعالجة الأحدث، فلا تتجاوزها التعليقات المتأخرة
    const used = me.used;
    const to = cmd.to ? cmd.to.replace(/\.+$/, '') : '';
    const other = to && to !== u && db.villagers[to] ? to : '';
    const point = (n) => { const k = plotOf(u); if (k) add(w.dist, hooks.districtOf(k), n); };

    if (cmd.c === 'gift' && other) {
      const a = CFG.gift.amount;
      if ((used.gift || 0) >= CFG.gift.perDay || hooks.funds(u) < a) return;
      add(used, 'gift', 1);
      me.bal -= a;
      U(other).bal += a;
      add(w.gen, u, a);
      point(2);
      post('gift', '🎁 @' + u + ' أهدى @' + other + ' ' + a + ' 🪙', { from: u, to: other });
    } else if (cmd.c === 'visit' && other) {
      if ((used.visit || 0) >= CFG.visit.perDay || used['v:' + other]) return;
      add(used, 'visit', 1);
      used['v:' + other] = 1;
      me.bal += CFG.visit.reward;
      U(other).bal += CFG.visit.reward;
      const key = [u, other].sort().join('|');
      add(S.pairs, key, 1);
      point(2);
      post('visit', '👋 @' + u + ' زار @' + other, { from: u, to: other });
      if (S.pairs[key] === CFG.visit.friendsAt) post('friends', '💞 صار @' + u + ' و@' + other + ' أصدقاء!', { from: u, to: other });
    } else if (cmd.c === 'fire') {
      const f = S.fire;
      if (!f || at < f.start - 60000 || at > f.end || f.helpers[u]) return;
      f.helpers[u] = 1;
      point(3);
      if (Object.keys(f.helpers).length >= f.need) finishFire(true);
    } else if (cmd.c === 'arrest') {
      const th = police().thief;
      if (!th || at < th.start - 60000 || at > th.end || th.helpers[u] || !isOfficer(u)) return;
      th.helpers[u] = 1;
      point(3);
      checkArrest();
    } else if (cmd.c === 'alert') {
      const P = police();
      const th = P.thief;
      if (u !== P.chief || !th || at < th.start - 60000 || at > th.end || used.alert || th.alert) return;
      used.alert = 1;
      th.alert = true;
      th.need = Math.max(1, th.need - 1);
      post('alert', '📢 مدير المركز @' + u + ' أعلن الاستنفار!', { from: u });
      checkArrest();
    } else if (cmd.c === 'job') {
      const first = !me.job;
      me.job = cmd.job;
      if (first) me.bal += CFG.salary;
      post('job', '💼 @' + u + ' يعمل الآن ' + cmd.job, { to: u });
    } else if (cmd.c === 'train' || cmd.c === 'study') {
      if (used[cmd.c]) return;
      used[cmd.c] = 1;
      if (cmd.c === 'train') me.skillT++; else me.skillS++;
      point(1);
    } else if (cmd.c === 'donate') {
      const p = S.project;
      const n = Math.floor(Math.min(cmd.n, CFG.donate.perDay - (used.donate || 0), hooks.funds(u), p.goal - p.got));
      if (!(n > 0)) return;
      add(used, 'donate', n);
      me.bal -= n;
      p.got += n;
      add(p.donors, u, n);
      add(w.gen, u, n);
      point(3);
      post('donate', '🏗️ @' + u + ' تبرع بـ ' + n + ' 🪙 لـ ' + p.name, { from: u });
      if (p.got >= p.goal) completeProject();
    } else if (cmd.c === 'vote' && db.villagers[to]) {
      const m = monthStr(at);
      const box = S.votes[m] || (S.votes[m] = {});
      if (to === u || box[u]) return;
      box[u] = to;
      Object.keys(S.votes).sort().slice(0, -3).forEach((x) => delete S.votes[x]);
    } else if (cmd.c === 'choose') {
      const m = mayor(at);
      if (!m || m.username !== u) return;
      S.mayorChoice = cmd.id;
      post('mayor', '👑 العمدة اختار المشروع القادم: ' + PROJECTS.find((x) => x.id === cmd.id).name, { from: u });
    }
  }

  function completeProject() {
    const p = S.project;
    const top = Object.keys(p.donors).sort((a, b) => p.donors[b] - p.donors[a]).slice(0, 5);
    S.landmarks.push({ id: p.id, name: p.name, donors: top, at: Date.now(), plot: '' });
    if (S.landmarks.length > 20) S.landmarks.shift();
    post('built', '🎉 اكتمل بناء ' + p.name + ' بتبرعات السكان!');
    S.fireworksUntil = Date.now() + 10 * 60000;
    newProject(S.mayorChoice);
    S.mayorChoice = '';
    placeLandmarks();
  }

  // يضع المعلم على أرض سكنية فارغة، ويعيده خلال أول 10 دقائق إن مسحه حفظ قديم من المتصفح
  function placeLandmarks() {
    const L = db.layout;
    let placed = false;
    if (!L || !L.plots) return placed;
    S.landmarks.forEach((m) => {
      if (m.plot && (Date.now() - m.at > 10 * 60000 || L.plots[m.plot])) return;
      const k = hooks.freePlot(L.plots);
      if (!k) return;
      m.plot = k;
      placed = true;
      L.plots[k] = { type: 'lm_' + m.id, label: m.name, level: 1, rot: 0, ox: 0, oz: 0, scale: 1 };
    });
    return placed;
  }

  function tick(now = Date.now()) {
    let changed = false;
    const f = S.fire;
    if (f && now > f.end + CFG.fire.grace * 60000) { finishFire(false); changed = true; }
    if (!S.fire && S.autoFire && now - S.lastFire > CFG.fire.everyHours * 3600000 && Object.keys(db.villagers).length >= CFG.fire.need) {
      changed = startFire(now) || changed;
    }
    const P = police();
    if (P.thief && now > P.thief.end + CFG.police.grace * 60000) { finishTheft(false); changed = true; }
    const today = dayStr(now);
    if (P.day !== today) { P.day = today; P.count = 0; changed = true; }
    // السرقات التلقائية موزعة على اليوم، ولا تبدأ إن لم يوجد شرطي
    if (!P.thief && P.auto && P.count < P.perDay && now - P.last >= DAY / P.perDay && officers().length) {
      if (startTheft(now)) { P.count++; changed = true; }
    }
    if (typeof db.followers === 'number') {
      const m = Math.floor(db.followers / 1000);
      if (S.milestone === null) { S.milestone = m; changed = true; }
      else if (m > S.milestone) {
        S.milestone = m;
        S.fireworksUntil = now + 10 * 60000;
        post('milestone', '🎆 وصلنا إلى ' + m * 1000 + ' متابع!');
        changed = true;
      }
    }
    if (placeLandmarks()) changed = true;
    if (changed) hooks.save();
  }

  const top = (map, n) => Object.keys(map || {}).sort((a, b) => map[b] - map[a]).slice(0, n).map((u) => ({ u, n: map[u] }));

  function view(now = Date.now()) {
    const cur = S.weeks[weekStr(now)] || { act: {}, dist: {}, gen: {}, fires: 0 };
    const last = S.weeks[weekStr(now - 7 * DAY)] || null;
    const f = S.fire;
    return {
      cfg: { fireNeed: CFG.fire.need, gift: CFG.gift.amount },
      fire: f ? { owner: f.owner, plot: f.plot, end: f.end, got: Object.keys(f.helpers).length, need: f.need } : null,
      project: { id: S.project.id, name: S.project.name, goal: S.project.goal, got: S.project.got, donors: top(S.project.donors, 5) },
      landmarks: S.landmarks.filter((m) => m.plot).map((m) => ({ plot: m.plot, name: m.name, donors: m.donors })),
      friends: Object.keys(S.pairs).filter((k) => S.pairs[k] >= CFG.visit.friendsAt).slice(-40).map((k) => k.split('|')),
      districts: top(cur.dist, 5),
      winner: last ? (top(last.dist, 1)[0] || {}).u || '' : '',
      mayor: mayor(now),
      candidates: (() => { const c = {}; Object.values(S.votes[monthStr(now)] || {}).forEach((u) => add(c, u, 1)); return top(c, 3); })(),
      season: season(now),
      seasonForce: S.seasonForce,
      autoFire: S.autoFire,
      fireworks: S.fireworksUntil > now,
      news: { active: top(cur.act, 3), generous: top(cur.gen, 3), fires: cur.fires },
      feed: S.feed.slice(-20),
      police: (() => {
        const P = police();
        const th = P.thief;
        return {
          thief: th ? { name: th.name, owner: th.owner, plot: th.plot, end: th.end, got: Object.keys(th.helpers).length, need: th.need } : null,
          chief: db.villagers[P.chief] ? P.chief : '',
          officers: officers().length, auto: P.auto, perDay: P.perDay, caught: P.caught,
          jail: P.jail.map((x) => x.name),
          cops: top(cur.cops, 3),
          lastCop: (last && top(last.cops, 1)[0]) || null
        };
      })()
    };
  }

  const userView = (u) => {
    const s = S.users[u];
    return s ? { scoin: s.bal, job: s.job || undefined, skillT: s.skillT || undefined, skillS: s.skillS || undefined } : { scoin: 0 };
  };

  function admin(action, value) {
    if (action === 'fire') return startFire(Date.now());
    if (action === 'season' && ['', 'ramadan', 'eid', 'off'].includes(value)) { S.seasonForce = value; return true; }
    if (action === 'autofire') { S.autoFire = !!value; return true; }
    if (action === 'fireworks') { S.fireworksUntil = Date.now() + 3 * 60000; return true; }
    if (action === 'thief') return startTheft(Date.now());
    if (action === 'autothief') { police().auto = !!value; return true; }
    if (action === 'perday' && +value >= 1 && +value <= 12) { police().perDay = Math.floor(+value); return true; }
    if (action === 'chief') {
      const raw = String(value || '').trim().replace(/^@/, '');
      // مطابقة اليوزر مهما كانت حالة الأحرف في المخزّن
      const u = raw ? Object.keys(db.villagers).find((k) => k === raw || k.toLowerCase() === raw.toLowerCase()) || '' : '';
      if (raw && !u) return false;
      police().chief = u;
      if (u) post('chief', '⭐ @' + u + ' هو مدير مركز الشرطة الجديد!', { to: u });
      return true;
    }
    return false;
  }

  return { onComment, tick, view, userView, admin, balance: (u) => (S.users[u] ? S.users[u].bal : 0) };
};
module.exports.parseCommand = parseCommand;
module.exports.seasonOf = seasonOf;
module.exports.CFG = CFG;
