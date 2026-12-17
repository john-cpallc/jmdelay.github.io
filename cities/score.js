/* Live ranking math for the phone site. Mirrors challenger/vote_weights.py.
   The city score is a weighted arithmetic mean of the precomputed percentiles.
   Every few cards, the slate swaps in a contrasting city so votes do not
   settle on one kind of place. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.Score = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const BANDS = ["top", "middle", "bottom"];

  function mean(values) {
    let sum = 0;
    let n = 0;
    for (const value of values) {
      if (value == null || !Number.isFinite(value)) continue;
      sum += value;
      n += 1;
    }
    return n ? sum / n : NaN;
  }

  function stdev(values) {
    const mu = mean(values);
    let acc = 0;
    for (const value of values) acc += (value - mu) ** 2;
    return Math.sqrt(acc / values.length);
  }

  function equalWeights(pillars) {
    const weights = {};
    const share = 1 / Math.max(pillars.length, 1);
    for (const pillar of pillars) weights[pillar] = share;
    return weights;
  }

  function cleanVotes(votes, known) {
    const ups = [];
    const downs = [];
    for (const [name, raw] of Object.entries(votes || {})) {
      const value = Number.parseInt(raw, 10);
      if (!known.has(name) || !value) continue;
      if (value > 0) ups.push(name);
      else downs.push(name);
    }
    return { ups, downs };
  }

  function sideMeans(metros, votes, pillars) {
    const known = new Set(metros.map((metro) => metro.name));
    const universe = {};
    for (const pillar of pillars) {
      universe[pillar] = mean(metros.map((metro) => metro.p[pillar]));
    }
    const { ups, downs } = cleanVotes(votes, known);

    function sideMean(names) {
      if (!names.length) return { ...universe };
      const rows = metros.filter((metro) => names.includes(metro.name));
      const got = {};
      let finite = 0;
      for (const pillar of pillars) {
        got[pillar] = mean(rows.map((metro) => metro.p[pillar]));
        if (Number.isFinite(got[pillar])) finite += 1;
      }
      return finite ? got : { ...universe };
    }

    return {
      upMean: sideMean(ups),
      downMean: sideMean(downs),
      nUp: ups.length,
      nDown: downs.length,
    };
  }

  function learnWeights(metros, votes, pillars, alpha) {
    const base = equalWeights(pillars);
    const known = new Set(metros.map((metro) => metro.name));
    const { ups, downs } = cleanVotes(votes, known);
    if (!ups.length && !downs.length) return base;

    const { upMean, downMean } = sideMeans(metros, votes, pillars);
    const delta = pillars.map((pillar) => {
      const value = upMean[pillar] - downMean[pillar];
      return Number.isFinite(value) ? value : 0;
    });
    const mu = mean(delta);
    const sd = stdev(delta);
    if (!(sd >= 1e-12)) return base;
    const weights = delta.map((value) => Math.exp(alpha * ((value - mu) / sd)));
    const total = weights.reduce((sum, value) => sum + value, 0);
    if (!(total > 0) || !Number.isFinite(total)) return base;
    const out = {};
    pillars.forEach((pillar, index) => {
      out[pillar] = weights[index] / total;
    });
    return out;
  }

  function voteCoverage(metros, votes, pillars, options) {
    const gapMin = options.separatedGap;
    const readySeparated = options.readySeparated;
    const readyDecisive = options.readyDecisive;
    const readyMinSide = options.readyMinSide == null ? 4 : options.readyMinSide;
    const { upMean, downMean, nUp, nDown } = sideMeans(metros, votes, pillars);
    let separated = 0;
    for (const pillar of pillars) {
      if (Math.abs(upMean[pillar] - downMean[pillar]) >= gapMin) separated += 1;
    }
    const decisive = nUp + nDown;
    return {
      nUp,
      nDown,
      decisive,
      separated,
      pillarCount: pillars.length,
      ready:
        nUp >= 1 &&
        nDown >= 1 &&
        (decisive >= readyDecisive ||
          (nUp >= readyMinSide && nDown >= readyMinSide && separated >= readySeparated)),
    };
  }

  function weightedArithmetic(percentiles, weights, pillars) {
    let weightSum = 0;
    for (const pillar of pillars) weightSum += weights[pillar] || 0;
    if (!(weightSum > 0)) return NaN;
    let acc = 0;
    for (const pillar of pillars) {
      const share = (weights[pillar] || 0) / weightSum;
      acc += share * (percentiles[pillar] || 0);
    }
    return acc;
  }

  function haversineMiles(lat1, lon1, lat2, lon2, radius) {
    const p1 = (lat1 * Math.PI) / 180;
    const p2 = (lat2 * Math.PI) / 180;
    const dPhi = ((lat2 - lat1) * Math.PI) / 180;
    const dLambda = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dPhi / 2) ** 2 +
      Math.cos(p1) * Math.cos(p2) * Math.sin(dLambda / 2) ** 2;
    return 2 * radius * Math.asin(Math.sqrt(a));
  }

  function driveHours(miles, roadFactor, mph) {
    return (miles * roadFactor) / mph;
  }

  function minRanks(scores) {
    const order = scores.map((score, index) => ({ score, index }));
    order.sort((a, b) => b.score - a.score || a.index - b.index);
    const ranks = new Array(scores.length);
    let cursor = 0;
    while (cursor < order.length) {
      let end = cursor;
      while (end < order.length && order[end].score === order[cursor].score) end += 1;
      const rank = cursor + 1;
      for (let i = cursor; i < end; i += 1) ranks[order[i].index] = rank;
      cursor = end;
    }
    return ranks;
  }

  function bottleneckOf(percentiles, weights, pillars) {
    let name = pillars[0];
    let worst = Infinity;
    for (const pillar of pillars) {
      if (!(weights[pillar] > 0)) continue;
      const value = percentiles[pillar];
      if (value < worst) {
        worst = value;
        name = pillar;
      }
    }
    return name;
  }

  function scoreAndFilter(metros, votes, originName, filters, bundle) {
    const pillars = bundle.pillars;
    const constants = bundle.constants;
    const weights = learnWeights(metros, votes, pillars, constants.voteTemperature);
    const origin = metros.find((metro) => metro.name === originName);
    const scored = metros.map((metro) => {
      let travelHours = null;
      if (
        origin &&
        Number.isFinite(origin.lat) &&
        Number.isFinite(origin.lon) &&
        Number.isFinite(metro.lat) &&
        Number.isFinite(metro.lon)
      ) {
        const miles = haversineMiles(
          origin.lat,
          origin.lon,
          metro.lat,
          metro.lon,
          constants.earthRadiusMiles
        );
        travelHours = driveHours(miles, constants.roadFactor, constants.driveMph);
      }
      return {
        ...metro,
        score: weightedArithmetic(metro.p, weights, pillars),
        travelHours,
        bottleneck: bottleneckOf(metro.p, weights, pillars),
      };
    });
    scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    const ranks = minRanks(scored.map((metro) => metro.score));
    scored.forEach((metro, index) => {
      metro.rank = ranks[index];
    });
    const filtered = scored.filter((metro) => {
      if (filters.useTravel && filters.maxTravel != null) {
        if (metro.travelHours != null && metro.travelHours > filters.maxTravel) return false;
      }
      if (filters.useRent && filters.maxRent != null) {
        if (metro.rent != null && metro.rent > filters.maxRent) return false;
      }
      if (filters.usePop && filters.minPop != null) {
        if (metro.population != null && metro.population < filters.minPop) return false;
      }
      return true;
    });
    filtered.forEach((metro, index) => {
      metro.neighborRank = index + 1;
    });
    return { filtered, weights };
  }

  function rankBands(count) {
    if (count <= 0) return [];
    if (count === 1) return [["middle", 0, 1]];
    if (count === 2) return [["top", 0, 1], ["bottom", 1, 2]];
    let topEnd = Math.max(Math.floor(count / 3), 1);
    let midEnd = Math.max(Math.floor((2 * count) / 3), topEnd + 1);
    midEnd = Math.min(midEnd, count - 1);
    return [["top", 0, topEnd], ["middle", topEnd, midEnd], ["bottom", midEnd, count]];
  }

  function centeredCosine(a, b) {
    const meanA = mean(a);
    const meanB = mean(b);
    const left = a.map((value) => value - meanA);
    const right = b.map((value) => value - meanB);
    const norm = (values) => Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
    const na = norm(left);
    const nb = norm(right);
    if (na < 1e-12 || nb < 1e-12) return 1;
    let dot = 0;
    for (let i = 0; i < left.length; i += 1) dot += left[i] * right[i];
    return dot / (na * nb);
  }

  function slatePrompt(band, label, hasVotes, explored) {
    if (!hasVotes) {
      if (explored) {
        return "No votes yet. This city is here so the first votes are not all the same kind of place.";
      }
      return `No votes yet. A yes or no starts the contrast, strongest on ${label}.`;
    }
    if (explored) {
      if (band === "top") {
        return "High on this list. Downvote if you would skip it. A different kind of place, so the list does not settle too early.";
      }
      if (band === "bottom") {
        return "Low on this list. Upvote if you would visit. A different kind of place, so the list does not settle too early.";
      }
      return "Middle of this list. Vote only with a clear yes or no. A different kind of place, so the list does not settle too early.";
    }
    if (band === "top") {
      return `High on this list. Downvote if you would skip it. A vote moves ${label}, which these votes still tie.`;
    }
    if (band === "bottom") {
      return `Low on this list. Upvote if you would visit. A vote moves ${label}, which these votes still tie.`;
    }
    return `Middle of this list. Vote only with a clear yes or no. A vote moves ${label}, which these votes still tie.`;
  }

  function spread(values) {
    const mu = mean(values);
    let peak = 0;
    for (const value of values) peak = Math.max(peak, Math.abs(value - mu));
    return peak;
  }

  function makeRng(seed) {
    let state = Number(seed) >>> 0;
    if (state === 0) state = 0x6d2b79f5;
    return function () {
      state |= 0;
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function suggestVoteSlate(ranked, votes, pillars, options) {
    const universe = options.universe || ranked;
    const perBand = options.perBand == null ? 1 : options.perBand;
    const labels = options.labels || {};
    const exclude = options.exclude || new Set();
    const ceiling = options.similarityCeiling == null ? 0.85 : options.similarityCeiling;
    const exploreEvery = options.exploreEvery == null ? 3 : options.exploreEvery;
    const seeded = options.seed != null && Number.isFinite(Number(options.seed));
    const rng =
      typeof options.random === "function" ? options.random : seeded ? makeRng(options.seed) : null;
    const exploreNow =
      !!rng &&
      (options.explore === true ||
        (exploreEvery > 0 && seeded && Math.abs(Math.trunc(Number(options.seed))) % exploreEvery === 0));
    if (!ranked.length || perBand <= 0) return [];

    const { upMean, downMean, nUp, nDown } = sideMeans(universe, votes, pillars);
    const hasVotes = nUp + nDown > 0;
    const gaps = pillars.map((pillar) => Math.abs(upMean[pillar] - downMean[pillar]));
    const span = Math.max(...gaps, 0);
    const flat = pillars.map((_, index) => {
      if (!hasVotes || span < 1e-12) return 1;
      return (span - gaps[index]) / span;
    });
    const voted = new Set();
    for (const [name, raw] of Object.entries(votes || {})) {
      if (Number.parseInt(raw, 10)) voted.add(name);
    }

    const byPos = new Map();
    ranked.forEach((metro, index) => {
      if (voted.has(metro.name) || exclude.has(metro.name)) return;
      const vector = pillars.map((pillar) => metro.p[pillar]);
      const shift = pillars.map((pillar, pillarIndex) => {
        const upShift = Math.abs(metro.p[pillar] - upMean[pillar]) / (nUp + 1);
        const downShift = Math.abs(metro.p[pillar] - downMean[pillar]) / (nDown + 1);
        return Math.max(upShift, downShift) * flat[pillarIndex];
      });
      let focus = 0;
      for (let i = 1; i < shift.length; i += 1) {
        if (shift[i] > shift[focus]) focus = i;
      }
      byPos.set(index, {
        pos: index,
        name: metro.name,
        vector,
        leverage: shift.reduce((sum, value) => sum + value, 0),
        focusPillar: pillars[focus],
      });
    });

    const direction = pillars.map((pillar) => upMean[pillar] - downMean[pillar]);
    const openDirection = spread(direction) > 1e-9;
    const picked = [];
    const chosen = [];

    function exploreWeight(rec, greedy) {
      const unlikePick = Math.max(1 - centeredCosine(rec.vector, greedy.vector), 0.05);
      if (!openDirection) return unlikePick;
      const unlikeVotes = Math.max(1 - centeredCosine(rec.vector, direction), 0.05);
      return unlikePick * unlikeVotes;
    }

    function sampleWeighted(rows, weightOf) {
      let total = 0;
      const weights = rows.map((rec) => {
        const weight = weightOf(rec);
        total += weight;
        return weight;
      });
      let draw = rng() * total;
      for (let i = 0; i < rows.length; i += 1) {
        draw -= weights[i];
        if (draw <= 0) return rows[i];
      }
      return rows[rows.length - 1];
    }

    function take(candidates, band) {
      const ordered = candidates.slice().sort((a, b) => b.leverage - a.leverage || a.pos - b.pos);
      const takenNames = new Set();

      function available(strict) {
        const pool = [];
        for (const rec of ordered) {
          if (takenNames.has(rec.name) || chosen.some((row) => row.name === rec.name)) continue;
          if (strict && picked.some((prev) => centeredCosine(rec.vector, prev) >= ceiling)) continue;
          pool.push(rec);
        }
        return pool;
      }

      function push(rec, explored) {
        const label = labels[rec.focusPillar] || rec.focusPillar.replace(/_/g, " ");
        chosen.push({
          name: rec.name,
          band,
          focusPillar: rec.focusPillar,
          leverage: rec.leverage,
          explored,
          prompt: slatePrompt(band, label, hasVotes, explored),
        });
        picked.push(rec.vector);
        takenNames.add(rec.name);
      }

      let taken = 0;
      while (taken < perBand) {
        const strictPool = available(true);
        const pool = strictPool.length ? strictPool : available(false);
        if (!pool.length) return;
        let rec = pool[0];
        let explored = false;
        if (taken === 0 && exploreNow && pool.length > 1) {
          rec = sampleWeighted(pool.slice(1), (row) => exploreWeight(row, pool[0]));
          explored = true;
        }
        push(rec, explored);
        taken += 1;
      }
    }

    for (const [band, start, end] of rankBands(ranked.length)) {
      const candidates = [];
      for (let index = start; index < end; index += 1) {
        if (byPos.has(index)) candidates.push(byPos.get(index));
      }
      take(candidates, band);
    }
    return chosen;
  }

  return {
    BANDS,
    learnWeights,
    voteCoverage,
    haversineMiles,
    driveHours,
    scoreAndFilter,
    suggestVoteSlate,
  };
});
