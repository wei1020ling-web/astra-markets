'use strict';

const fs = require('node:fs');
const path = require('node:path');

const version = '[a-f0-9]{7,40}';
const date = '\\d{4}-\\d{2}-\\d{2}';
const versionPattern = new RegExp('^' + version + '$');
const headingPattern = new RegExp('^### (?:正式站发布|当前正式站|上次网站交接) · `(' + version + ')` · (' + date + ')(?: · (.+))?$');
const currentPattern = new RegExp('^### 本次发布 · (' + date + ')(?: · (.+))?$');
const rowPattern = new RegExp('^\\| (' + date + ') \\| `(' + version + ')` \\| (.+) \\|$');

function plain(text) {
  return String(text || '').replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').trim();
}

function summarizeText(text) {
  const cleaned = plain(text).replace(/^Astra Markets\s*/, '');
  const firstClause = cleaned.split(/[。！？]/)[0].trim() || cleaned;
  return firstClause.length > 36 ? firstClause.slice(0, 35).trim() + '…' : firstClause;
}

function compileReleases(markdown, revision) {
  const entries = [];
  let inside = false;
  let entry = null;
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '## 网站版本交接') {
      inside = true;
      continue;
    }
    if (!inside) continue;
    if (line.startsWith('## ')) break;
    if (line.startsWith('### ')) {
      const published = line.match(headingPattern);
      const current = line.match(currentPattern);
      entry = null;
      if (published) {
        entry = {version: published[1], date: published[2], summary: published[3] ? plain(published[3]) : '', changes: []};
      } else if (current && versionPattern.test(revision)) {
        entry = {version: revision, date: current[1], summary: current[2] ? plain(current[2]) : '', changes: []};
      }
      if (entry) entries.push(entry);
    } else if (line.startsWith('- ') && entry) {
      entry.changes.push(plain(line.slice(2)));
    } else {
      const row = line.match(rowPattern);
      if (row) {
        const change = plain(row[3]);
        entries.push({version: row[2], date: row[1], summary: summarizeText(change), changes: [change]});
      }
    }
  }
  const seen = new Set();
  return entries
    .filter(item => {
      if (!item.changes.length || seen.has(item.version)) return false;
      seen.add(item.version);
      return true;
    })
    .map(item => ({
      version: item.version,
      date: item.date,
      summary: item.summary || summarizeText(item.changes[0]),
      changes: item.changes,
    }));
}

const releaseNotesCache = new Map();

function readReleaseNotes(root) {
  const bundled = path.join(root, 'finance-release-notes.json');
  try {
    const stat = fs.statSync(bundled);
    const signature = `${stat.mtimeMs}:${stat.size}`;
    const cached = releaseNotesCache.get(bundled);
    if (cached?.signature === signature) return cached.releases;
    const releases = JSON.parse(fs.readFileSync(bundled, 'utf8'));
    if (releaseNotesCache.size >= 16 && !releaseNotesCache.has(bundled)) {
      releaseNotesCache.delete(releaseNotesCache.keys().next().value);
    }
    releaseNotesCache.set(bundled, {signature, releases});
    return releases;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const logFile = path.join(root, 'PROJECT-LOG.md');
  const revFile = path.join(root, 'lib', 'release-revision.txt');
  const logStat = fs.statSync(logFile);
  const revStat = fs.statSync(revFile);
  const signature = `${logStat.mtimeMs}:${logStat.size}|${revStat.mtimeMs}:${revStat.size}`;
  const cacheKey = logFile + '|' + revFile;
  const cached = releaseNotesCache.get(cacheKey);
  if (cached?.signature === signature) return cached.releases;
  const releases = compileReleases(
    fs.readFileSync(logFile, 'utf8'),
    fs.readFileSync(revFile, 'utf8').trim(),
  );
  if (releaseNotesCache.size >= 16 && !releaseNotesCache.has(cacheKey)) {
    releaseNotesCache.delete(releaseNotesCache.keys().next().value);
  }
  releaseNotesCache.set(cacheKey, {signature, releases});
  return releases;
}

if (require.main === module) {
  const [source, revisionFile, output] = process.argv.slice(2);
  const releases = compileReleases(fs.readFileSync(source, 'utf8'), fs.readFileSync(revisionFile, 'utf8').trim());
  fs.writeFileSync(output, JSON.stringify(releases));
}

module.exports = {compileReleases, readReleaseNotes};
