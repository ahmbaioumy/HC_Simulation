/* WFM VALIDATION TEST. Open index.html in Chrome, press F12, open Console, paste this whole file, press Enter.
   It calls the app's own functions and changes nothing in the app. Takes up to a minute. */
(() => {
  const K = WFM_KERNEL, D = WFM_DES, S = WFM_SCHED, T = WFM_DATA;
  const copy = (x) => JSON.parse(JSON.stringify(x));
  const base = Object.assign(copy(WFM_UI.state.settings), {
    model: 'ERLANG_AMAX', targetMode: 'SLA_ASA', targetSL: 0.8, targetSLSec: 20, targetASA: 20, targetAnswer: 0.9,
    slDef: 'A', shortAbandonSec: 0, occCapEnabled: false, occCap: 0.85, minStaffEnabled: false, minStaff: 2,
    shrinkage: 0.12, absenteeism: 0.05, adherence: 0.92, productiveHours: 7.5, weeklyOffDays: 2,
    weeklyRosterHCOverride: 0, seed: 202601, replications: 20, distribution: 'exponential', stochasticOffPhone: false
  });
  function load(csv) {
    const p = T.parseCSV(csv), m = T.autoMapColumns(p.headers);
    return T.ingestMappedData(p, m, 'ISO', 1800, true);
  }
  // Same path as the screen. After the fix the app must expose WFM_SCHED.buildPlan and use it itself.
  function plan(set, edit) {
    const days = load(T.generateSampleCSV()).dayInputs;
    if (edit) edit(days);
    if (S.buildPlan) return Object.assign({ days }, S.buildPlan(days, set));
    const pre = S.evaluatePlan(days, set, null);
    const models = pre.days.map((d, i) => ({ date: d.date, openSec: d.openSec, closeSec: d.closeSec, intervals: d.intervals,
      hcOverride: days[i].override.hc != null ? days[i].override.hc : null,
      offOverride: days[i].override.offCount != null ? days[i].override.offCount : null }));
    const roster = S.generateWeeklyRoster(models, set, { seed: 0 });
    return { days, roster, evalRes: S.evaluatePlan(days, set, roster) };
  }
  const setHC = (n) => (days) => days.forEach((d) => d.intervals.forEach((iv) => (iv.hc = n)));
  const sched = (p) => p.roster.days.map((d) => d.agents.length);
  const workDays = (p) => p.roster.agentPool.map((a) => Object.keys(a.shiftsByDay).length);
  const payload = (p, i) => {
    const d = p.evalRes.days[i];
    return { date: d.date, openSec: d.openSec, closeSec: d.closeSec, agents: d.agents, intervals: d.intervals };
  };
  const results = [];
  const test = (id, name, fn) => {
    try { const [ok, got] = fn(); results.push({ id, result: ok ? 'PASS' : 'FAIL', test: name, actual: String(got) }); }
    catch (e) { results.push({ id, result: 'ERROR', test: name, actual: e.message }); }
  };

  // ---- data ----
  test('D01', 'CSV without an absenteeism column loads with no errors', () => {
    const r = load('Date,Interval Start,Inbound Volume,Inbound AHT,Max Patience,HC\n2026-10-05,08:00,40,300,180,30\n2026-10-05,08:30,45,300,180,30');
    return [r.errors.length === 0 && r.dayInputs.length === 1, r.errors.length + ' errors'];
  });
  test('D02', 'Sample data has one HC value per date (HC is a daily figure)', () => {
    const n = load(T.generateSampleCSV()).dayInputs.map((d) => new Set(d.intervals.map((i) => i.hc)).size);
    return [n.every((x) => x === 1), 'distinct HC values per day: ' + n.join(',')];
  });

  // ---- headcount (HC = total roster headcount before off days) ----
  const p40 = plan(base, setHC(40)), p12 = plan(base, setHC(12)), p15 = plan(base, setHC(15)), p200 = plan(base, setHC(200));
  test('H01', 'HC 15 (less than needed): never more than 15 agents, daily or weekly', () =>
    [p15.roster.agentPool.length <= 15 && sched(p15).every((n) => n <= 15), 'pool ' + p15.roster.agentPool.length + ', daily ' + sched(p15)]);
  test('H02', 'HC 12 gives a lower service level than HC 40', () => {
    const a = p12.evalRes.days[0].sl, b = p40.evalRes.days[0].sl;
    return [a < b - 0.05, 'HC12 ' + a.toFixed(3) + ', HC40 ' + b.toFixed(3)];
  });
  test('H03', 'HC 15, 2 off days: nobody works more than 5 days and weekly agent-days <= 75', () => {
    const w = workDays(p15), total = sched(p15).reduce((a, b) => a + b, 0);
    return [Math.max(...w) <= 5 && total <= 75, 'max days ' + Math.max(...w) + ', agent-days ' + total];
  });
  test('H04', 'Every day: HC shown is the HC supplied, and scheduled + off = HC', () => {
    const bad = p15.evalRes.days.filter((d) => d.dayHC !== 15 || d.dailySchedHC + d.offCount !== 15);
    return [bad.length === 0, p15.evalRes.days.map((d) => d.dailySchedHC + '+' + d.offCount).join(' ')];
  });
  test('H05', 'Planner HC 80 on day 1 only does not inflate other days', () => {
    const p = plan(base, (d) => { setHC(40)(d); d[0].override.hc = 80; });
    return [sched(p).slice(1).every((n) => n <= 40), 'daily ' + sched(p)];
  });
  test('H06', 'Off count 0 on all days: rule kept, or roster flagged invalid with a warning', () => {
    const p = plan(base, (d) => { setHC(40)(d); d.forEach((x) => (x.override.offCount = 0)); });
    const max = Math.max(...workDays(p)), flagged = p.roster.warnings.length > 0 && p.roster.valid === false;
    return [max <= 5 || flagged, 'max days ' + max + ', flagged ' + flagged];
  });
  test('H07', 'Required weekly HC does not depend on the HC supplied', () => {
    const p = plan(base, (d) => { setHC(12)(d); d[0].override.hc = 300; });
    return [p.roster.reqWeeklyHC === p200.roster.reqWeeklyHC, p.roster.reqWeeklyHC + ' vs ' + p200.roster.reqWeeklyHC];
  });

  // ---- roster ----
  const ample = plan(base, setHC(Math.ceil(p200.roster.reqWeeklyHC * 1.25)));
  test('R01', 'Shifts inside opening hours, breaks inside shifts', () => {
    let bad = 0;
    ample.roster.days.forEach((d, i) => d.agents.forEach((a) => {
      const day = ample.evalRes.days[i];
      if (a.startSec < day.openSec || a.endSec > day.closeSec || a.breaks.some((b) => b.start < a.startSec || b.end > a.endSec)) bad++;
    }));
    return [bad === 0, bad + ' bad shifts'];
  });
  test('R02', 'With 25% spare HC, at least 95% of intervals meet required on-floor staff', () => {
    let ok = 0, n = 0;
    ample.roster.days.forEach((d) => d.reqCurve.forEach((q, i) => { n++; if (d.scheduledHC[i] - d.breakAgents[i] >= q - 0.05) ok++; }));
    return [ok / n >= 0.95, (100 * ok / n).toFixed(1) + '%'];
  });
  test('R03', 'At least 80% of agents keep the same start time all week', () => {
    const list = ample.roster.agentPool.filter((a) => Object.keys(a.shiftsByDay).length);
    const same = list.filter((a) => new Set(Object.values(a.shiftsByDay).map((s) => s.startSec)).size === 1).length;
    return [same / list.length >= 0.8, (100 * same / list.length).toFixed(0) + '%'];
  });

  // ---- erlang (regression guard) ----
  const rq = (o) => K.requiredStaffing(Object.assign({}, base, { maxPatience: 120, avgPatience: 120, intervalSec: 1800 }, o)).reqAgents;
  test('K01', 'Required agents match reference values', () => {
    const got = [rq({ calls: 100, aht: 180 }), rq({ calls: 100, aht: 180, targetMode: 'ANSWER', targetAnswer: 0.95 }),
      rq({ calls: 600, aht: 300 }), rq({ calls: 600, aht: 300, targetMode: 'ANSWER', targetAnswer: 0.95 }),
      rq({ calls: 100, aht: 180, model: 'ERLANG_C' }), rq({ calls: 0, aht: 0 })];
    return [String(got) === '13,11,108,96,14,0', got];
  });

  // ---- simulation ----
  test('S01', 'Changing the ASA target does not change the SL threshold', () => {
    const run = (asa) => S.evaluatePlan(ample.days, Object.assign({}, base, { targetASA: asa }), ample.roster).days[0].sl;
    const a = run(20), b = run(60);
    return [Math.abs(a - b) < 1e-9, 'SL ' + a.toFixed(4) + ' -> ' + b.toFixed(4)];
  });
  const day0 = payload(p40, 0);
  test('S02', 'Occupancy cap changes the simulation when it binds', () => {
    const d = Object.assign({}, day0, { agents: day0.agents.slice(0, 14) });
    const run = (on) => D.runSimulation([d], Object.assign({}, base, { occCapEnabled: on, occCap: 0.5 })).daySummaries[0].sl.mean;
    const a = run(true), b = run(false);
    return [a < b - 0.02, 'cap on ' + a.toFixed(3) + ', off ' + b.toFixed(3)];
  });
  let planned = 0, taken = 0, obIn = 0, obDone = 0, eff = 0;
  for (let s = 1; s <= 20; s++) {
    const ob = D.generateOutboundStream(day0.intervals, s, day0.closeSec, 1800);
    const m = D.simulateDay(day0, Object.assign({}, base, { maxLogEvents: 500000 }),
      D.generateArrivalStream(day0.intervals, s, day0.openSec, day0.closeSec, base), ob, true);
    planned += day0.agents.reduce((n, a) => n + a.breaks.length, 0);
    taken += m.replayLog.events.filter((e) => e.type === 'AGENT' && e.state === 'BREAK').length;
    obIn += ob.length; obDone += m.outboundCalls; eff += m.effectiveAgentSec;
  }
  test('S03', 'No planned break is lost in the simulation', () => [taken === planned, taken + ' of ' + planned]);
  test('S04', 'No outbound work is silently dropped (>= 99% handled)', () => [obDone >= 0.99 * obIn, obDone + ' of ' + obIn]);
  test('S05', 'Simulated available time within 2% of the analytic figure', () => {
    const ana = p40.evalRes.days[0].intervals.reduce((n, i) => n + i.capacity.effectiveAgentTime, 0);
    const r = eff / 20 / ana;
    return [Math.abs(r - 1) <= 0.02, 'simulated / analytic = ' + r.toFixed(3)];
  });
  test('S06', 'Queue engine matches the exact A-Max result (10 erlangs, 14 agents)', () => {
    let sl = 0, asa = 0;
    for (let s = 1; s <= 10; s++) {
      const iv = [{ startSec: 0, calls: 40000, aht: 180, maxPatience: 120, scheduledHC: 14 }];
      const m = D.simulateDay({ date: 'x', openSec: 0, closeSec: 720000, intervals: iv },
        { intervalSec: 720000, applyShrinkAdh: false, targetSLSec: 20, shortAbandonSec: 0, slDef: 'A', maxLogEvents: 5 },
        D.generateArrivalStream(iv, s * 31, 0, 720000, { intervalSec: 720000 }), [], false);
      sl += m.sl / 10; asa += m.asa / 10;
    }
    return [Math.abs(sl - 0.896) <= 0.01 && Math.abs(asa - 5.91) <= 0.6, 'SL ' + sl.toFixed(3) + ', ASA ' + asa.toFixed(2)];
  });

  // ---- best of N ----
  const bn = S.runBestOfN(ample.days.slice(0, 2), Object.assign({}, base, { replications: 37 }),
    S.generateWeeklyRoster(ample.evalRes.days.slice(0, 2), base, { seed: 0 }), { nCandidates: 60, topK: 3, seed: 1 });
  test('B01', 'Best of N accepts the user value of N (60 asked)', () => [bn.totalGenerated === 60, bn.totalGenerated]);
  test('B02', 'Final validation uses the user replications (37 asked)', () =>
    [bn.stage3.winner.sim.replications === 37, bn.stage3.winner.sim.replications]);

  const passed = results.filter((r) => r.result === 'PASS').length;
  console.table(results);
  console.log('SCORE: ' + passed + ' of ' + results.length + ' passed');
  return { passed, total: results.length, results };
})()
