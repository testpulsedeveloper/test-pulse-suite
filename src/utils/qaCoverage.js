/**
 * qaCoverage.js — who designed a test case, for phase 03 "Construir" (v4.51.0).
 *
 * The STLC is QA's lifecycle (ISTQB / ISO 29119): the coverage of phase 03 counts only the test
 * cases designed by QA. UAT scenarios are an acceptance level owned by the business and are
 * shown apart; cases written by Dev are context, not QA work. The author is the Jira REPORTER
 * of the test case, mapped to a team with the "Equipos" list of Configuración.
 *
 * A case whose reporter has no team counts as QA, so a project that has not filled in the
 * teams keeps exactly the figures it had before.
 */

/** 'qa' | 'uat' | 'dev' for a test case issue, given accountId → team. */
export function caseTeam(caseIssue, teamByAccount) {
  const id = caseIssue?.fields?.reporter?.accountId;
  const team = id && teamByAccount ? teamByAccount.get(String(id)) : '';
  return team === 'uat' || team === 'dev' ? team : 'qa';
}

/** Map accountId → team from the members stored by "Equipos" ([{ accountId, team }]). */
export function teamMapOf(members) {
  const map = new Map();
  (Array.isArray(members) ? members : []).forEach(m => { if (m?.accountId && m?.team) map.set(String(m.accountId), String(m.team)); });
  return map;
}

/**
 * Splits the cases linked to each story by team.
 * @param {Array<{caseKeys: string[]}>} stories one entry per story
 * @param {Map<string,string>} teamOfCase case key → 'qa' | 'uat' | 'dev' (missing = 'qa')
 * @returns {{ storiesWithQaCases: number, qa: Set<string>, uat: Set<string>, dev: Set<string> }}
 */
export function splitStoryCases(stories, teamOfCase) {
  const out = { storiesWithQaCases: 0, qa: new Set(), uat: new Set(), dev: new Set() };
  for (const s of stories || []) {
    let hasQa = false;
    for (const key of s.caseKeys || []) {
      const t = teamOfCase.get(key) || 'qa';
      out[t].add(key);
      if (t === 'qa') hasQa = true;
    }
    if (hasQa) out.storiesWithQaCases++;
  }
  return out;
}
