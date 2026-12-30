/** The plain-script twin of src/utils/naver-search-count.ts for scheduled jobs: one byte in LEWORD_SEARCH_COUNT_FILE per search. */
'use strict';
const fs = require('fs');
const { searchLimitsApply } = require('./naver-search-limits.cjs');

/** Counts one search and says whether it may be made. Without a count file (a run by hand on a PC) nothing is counted. */
function takeSearch(now = Date.now(), env = process.env) {
  const file = env.LEWORD_SEARCH_COUNT_FILE;
  if (!file) return true;
  let made = 0;
  try { made = fs.statSync(file).size; } catch { /* the first search of this job */ }
  const left = env.LEWORD_SEARCH_DAY_LEFT;
  if (searchLimitsApply(now) && left !== undefined && left !== '' && made >= Number(left)) return false;
  try { fs.appendFileSync(file, '.'); } catch { /* never stops a search */ }
  return true;
}

module.exports = { takeSearch };
