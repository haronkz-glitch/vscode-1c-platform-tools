// node replay.cjs layers1.json [layers2.json] from a single Host with shared key IDs.
// Lookup approximated by start (after the first fingerprint), publication by end.
// Only S9 leaders. Neither S8 nor other consumers of cachedByFiles are included.
// Rows already joined to active work stay joined. Replays keep the original scheduling.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const traces = process.argv.slice(2).map(f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')));
assert(traces.length);
const key = x => [x.key, x.rev, x.fp].join('/');
const command = x => Number.isFinite(x.sent);
const success = x => x.ok && x.full;
const complete = x => command(x) && success(x) && Number.isFinite(x.received);
const tally = (rows, selector) => {
    const h = {};
    for (const x of rows) {
        const v = selector(x);
        h[v] = (h[v] ?? 0) + 1;
    }
    return h;
};

function intervals(rows) {
    let total = 0, union = 0, last = -Infinity;
    for (const x of rows.filter(r => Number.isFinite(r.received)).sort((a, b) => a.sent - b.sent)) {
        assert(x.received >= x.sent);
        total += x.received - x.sent;
        union += Math.max(0, x.received - Math.max(last, x.sent));
        last = Math.max(last, x.received);
    }
    return { totalS: +(total / 1000).toFixed(3), unionS: +(union / 1000).toFixed(3) };
}

function timeline(rows, from) {
    return rows.flatMap(x => [[from(x), 0, x], [x.end, 1, x]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

function replay(limit, lru, session) {
    const cache = new Map();
    return traces.map(rows => {
        if (!session)
            cache.clear();
        const hits = new Set();
        let peak = cache.size;
        const leaders = rows.filter(x => x.leader && !x.member);
        for (const [, done, x] of timeline(leaders, x => x.start)) {
            const k = key(x);
            if (!done) {
                if (!cache.has(k))
                    continue;
                hits.add(x);
                if (lru) {
                    cache.delete(k);
                    cache.set(k, true);
                }
            }
            else if (!hits.has(x) && success(x)) {
                if (!cache.has(k) && cache.size >= limit)
                    cache.delete(cache.keys().next().value);
                cache.set(k, true);
                peak = Math.max(peak, cache.size);
            }
        }
        const avoided = leaders.filter(x => hits.has(x) && command(x));
        const lost = leaders.filter(x => !hits.has(x) && !command(x) && x.ok);
        return { loads: leaders.length - hits.size, avoided: avoided.length, lost: lost.length, peak };
    });
}
const earlier = new Map(), byObject = new Map(), lastState = new Map();
const report = traces.map((rows, i) => {
    for (const x of rows) {
        assert(Number.isFinite(x.start) && x.end >= x.start && x.key != null && x.rev != null && x.fp != null);
        if (command(x))
            assert(x.sent >= x.start && (x.leader || x.member));
    }
    const external = rows.filter(command);
    const normal = external.filter(x => !x.member);
    const prior = new Map(), within = [], between = [], gaps = [];
    const classes = new Map(), pending = new Set();
    let sent = 0, overlap = 0;
    for (const [, done, x] of timeline(normal, x => x.sent)) {
        const k = key(x);
        if (done) {
            pending.delete(k);
            lastState.set(k, success(x) ? 'success' : x.ok ? 'incomplete' : 'failed');
            if (complete(x)) {
                prior.set(k, x);
                earlier.set(k, x);
                byObject.set(x.key, x);
            }
        }
        else {
            if (pending.has(k))
                overlap++;
            pending.add(k);
            if (prior.has(k)) {
                classes.set(x, 'within');
                within.push(x);
                gaps.push(sent - prior.get(k).ordinal - 1);
            }
            else if (earlier.has(k)) {
                classes.set(x, 'between');
                between.push(x);
            }
            else if (lastState.has(k)) {
                classes.set(x, lastState.get(k));
            }
            else if (byObject.has(x.key)) {
                classes.set(x, byObject.get(x.key).rev === x.rev ? 'differentFingerprint' : 'differentRevision');
            }
            else
                classes.set(x, 'first');
            x.ordinal = sent++;
        }
    }
    gaps.sort((a, b) => a - b);
    const repeated = [...within, ...between];
    const others = external.filter(x => !['within', 'between'].includes(classes.get(x)));
    return {
        pass: i + 1, layers: rows.length, leaders: rows.filter(x => x.leader).length,
        joined: rows.filter(x => !x.member && !x.leader && x.ok).length,
        hit: rows.filter(x => x.leader && !command(x) && x.ok).length,
        forMember: rows.filter(x => x.member).length, external: external.length, normal: normal.length,
        uniqueNormalKeys: new Set(normal.map(key)).size, uniqueNormalObjects: new Set(normal.map(x => x.key)).size,
        uniqueSuccessfulKeys: prior.size, allSeenSuccessfulKeys: earlier.size,
        files: tally(rows, x => x.files), dirs: tally(rows, x => x.dirs), revisions: tally(rows, x => x.rev),
        outcomes: tally(external, x => x.ok ? (x.full ? 'complete' : 'incomplete') : 'failed'),
        normalCommands: tally(normal, x => classes.get(x)), overlap,
        withinGapP50P95: [0.5, 0.95].map(p => gaps[Math.floor(gaps.length * p)]),
        repeatedIncomplete: repeated.filter(x => !success(x)).length,
        all: intervals(external), within: intervals(within), between: intervals(between),
        repeated: intervals(repeated), others: intervals(others)
    };
});
console.log(JSON.stringify(report, null, 2));
for (const limit of [64, 100, 256, 512, 1024, 2048, 4096, Infinity]) {
    const tests = { limit: Number.isFinite(limit) ? limit : 'all', fifo: replay(limit, false, false), lru: replay(limit, true, false) };
    if (traces.length > 1)
        tests.sharedLRU = replay(limit, true, true);
    console.log(JSON.stringify(tests));
}
