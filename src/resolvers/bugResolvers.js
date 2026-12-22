/**
 * Bug Inspection, SLA Resolution Time & In-App Editing Resolvers
 *
 * Encapsulates:
 * - getBugsResolutionTime (SLA phase timing using business hours)
 * - getBugDetailsBatch (Lightweight batch bug status/priority/resolution lookup)
 * - getBugFullDetails (Full Bug slide-out panel inspection, custom field discovery, editmeta, transitions)
 * - updateBugIssue (In-app Bug editing for assignee, status transitions, *Severity, fixVersions, estimatedDate, environment, resolution)
 * - addBugComment (In-app Bug comment posting with multipart attachment uploads)
 */

import api, { route } from '@forge/api';
import { envFromTestPulseDescription } from '../utils/bugForm.js';
import { getBusinessMilliseconds, analyzeBugChangelog } from '../utils/slaHelpers.js';
import { invalidateProjectReportCache } from '../utils/reportSnapshotCache.js';
import { DEFAULT_CUSTOM_FIELDS, resolveCustomFields } from '../utils/customFieldConfig.js';
import { jqlQuote } from '../utils/jqlHelpers.js';
import { TRANSLATION_PROP, currentTranslation } from '../utils/bugTranslation.js';

// ── Fecha Estimada de Solución helpers ──
// Only DATE / DATETIME custom fields whose name clearly means "estimated solution date" may be
// used. The old match on any name containing "estimated" also caught fields such as
// "Estimated Hours" or "Estimated start date" and could read or write the wrong field.
export const isEstDateFieldName = (rawName) => {
  const n = String(rawName || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return (
    n.includes('fecha estimada') ||
    n.includes('fecha de solucion') ||
    n.includes('solucion estimada') ||
    n.includes('estimated resolution') ||
    n.includes('estimated fix') ||
    n.includes('estimated solution')
  );
};
export const isDateFieldType = (type) => type === 'date' || type === 'datetime';

/**
 * Value to send to Jira for a "YYYY-MM-DD" chosen in the UI.
 * DATETIME fields get 12:00 UTC: it is the same calendar day everywhere from UTC-11 to UTC+11.
 * Sending a bare date to a DATETIME field is stored as 00:00 UTC, which in Mexico (UTC-6) is
 * the PREVIOUS day at 18:00, the "one day less" bug.
 */
export const toEstDateFieldValue = (cleanDate, fieldType) => {
  if (!cleanDate) return null;
  return fieldType === 'datetime' ? `${cleanDate}T12:00:00.000+0000` : cleanDate;
};

// Field id -> schema type ('date', 'datetime', …), cached per instance for 10 minutes.
let _fieldTypeCache = { at: 0, map: null };
async function getFieldTypeMap() {
  if (_fieldTypeCache.map && Date.now() - _fieldTypeCache.at < 10 * 60 * 1000) return _fieldTypeCache.map;
  const map = {};
  const nameMap = {};
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/field`);
    if (res.ok) {
      for (const fld of (await res.json()) || []) {
        if (!fld?.id) continue;
        map[fld.id] = fld.schema?.type || null;
        nameMap[fld.id] = fld.name || '';
      }
    }
  } catch (_) {}
  _fieldTypeCache = { at: Date.now(), map: { types: map, names: nameMap } };
  return _fieldTypeCache.map;
}
import { summarizeJiraError } from '../utils/jiraErrors.js';

// Helper to extract plain editable text from Jira's Environment field (which may be ADF or HTML/string)
function extractPlainTextFromEnv(rawEnv, renderedEnv) {
  if (!rawEnv && !renderedEnv) return '';
  if (typeof rawEnv === 'string') {
    return rawEnv.replace(/<[^>]+>/g, '').trim();
  }
  if (rawEnv && typeof rawEnv === 'object') {
    const walkAdf = (node) => {
      if (!node) return '';
      if (Array.isArray(node)) return node.map(walkAdf).join('');
      if (node.type === 'text') return node.text || '';
      if (node.type === 'hardBreak') return '\n';
      const inner = node.content ? walkAdf(node.content) : '';
      if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'listItem') {
        return inner + '\n';
      }
      return inner;
    };
    return walkAdf(rawEnv).replace(/\n{3,}/g, '\n\n').trim();
  }
  if (typeof renderedEnv === 'string') {
    return renderedEnv
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .trim();
  }
  return '';
}

export function registerBugResolvers(resolver) {
  // === Bug Resolution Time ===
  resolver.define('getBugsResolutionTime', async ({ payload }) => {
    const { bugKeys } = payload;
    if (!bugKeys || !Array.isArray(bugKeys) || bugKeys.length === 0) {
      return {
        nuevoAnalisis: 0,
        analisisCurso: 0,
        cursoResuelta: 0,
        resueltaCerrada: 0,
        averageHours: 0
      };
    }

    let sumNuevoAnalisis = 0, cntNuevoAnalisis = 0;
    let sumAnalisisCurso = 0, cntAnalisisCurso = 0;
    let sumCursoResuelta = 0, cntCursoResuelta = 0;
    let sumResueltaCerrada = 0, cntResueltaCerrada = 0;

    let totalHours = 0;
    let countTotal = 0;
    let bugsReopened = 0;

    try {
      const uniqueBugKeys = Array.from(new Set(bugKeys.map(k => String(k || '').trim()).filter(Boolean)));
      const allBugIssues = [];
      for (let i = 0; i < uniqueBugKeys.length; i += 50) {
        const chunk = uniqueBugKeys.slice(i, i + 50);
        const jql = `key in (${chunk.map(k => jqlQuote(k)).join(',')})`;
        const response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
          method: 'POST',
          headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jql,
            expand: 'changelog',
            fields: ['created', 'status', 'resolutiondate'],
            maxResults: chunk.length
          })
        });
        if (response.ok) {
          const data = await response.json();
          allBugIssues.push(...(data.issues || data.values || []));
        }
        if (i + 50 < uniqueBugKeys.length) {
          await new Promise(r => setTimeout(r, 80));
        }
      }

      for (const issue of allBugIssues) {
        const changelog = issue.changelog?.histories || [];
        const changelogMeta = analyzeBugChangelog(issue);
        const baseStartStr = (changelogMeta.isReopened && changelogMeta.reopenedAt)
          ? changelogMeta.reopenedAt
          : (issue.fields?.created || null);
        const createdTime = new Date(baseStartStr || Date.now()).getTime();

        let times = { atencion: null, resuelta: null, cerrada: null };
        const isReopened = changelogMeta.isReopened;

        for (const history of changelog) {
          const time = new Date(history.created).getTime();
          if (time < createdTime) continue; // Only measure phases within the active cycle (after reopen if reopened)
          const statusItem = (history.items || []).find(item => item.field === 'status');
          if (statusItem) {
            const toString = (statusItem.toString || '').toLowerCase();

            if (toString.includes('analisis') || toString.includes('análisis') || toString.includes('curso') || toString === 'in progress' || toString.includes('revis') || toString.includes('review')) {
              if (!times.atencion || time < times.atencion) times.atencion = time;
            } else if (toString.includes('resuelta') || toString === 'resolved' || toString === 'done' || toString.includes('listo')) {
              if (!times.resuelta || time < times.resuelta) times.resuelta = time;
            } else if (toString.includes('cerrada') || toString === 'closed' || toString.includes('aceptado')) {
              if (!times.cerrada || time < times.cerrada) times.cerrada = time;
            }
          }
        }

        // Diffs in ms using Business Hours
        if (times.atencion) {
          sumNuevoAnalisis += getBusinessMilliseconds(createdTime, times.atencion);
          cntNuevoAnalisis++;
        } else if (times.resuelta) {
          sumNuevoAnalisis += getBusinessMilliseconds(createdTime, times.resuelta);
          cntNuevoAnalisis++;
        }

        if (times.atencion && times.resuelta && times.resuelta > times.atencion) {
          sumAnalisisCurso += getBusinessMilliseconds(times.atencion, times.resuelta);
          cntAnalisisCurso++;
        }

        if (times.resuelta && times.cerrada && times.cerrada > times.resuelta) {
          sumCursoResuelta += getBusinessMilliseconds(times.resuelta, times.cerrada);
          cntCursoResuelta++;
        }

        if (isReopened) {
          bugsReopened++;
        }

        if (typeof changelogMeta.resolutionBusinessHours === 'number' && !isNaN(changelogMeta.resolutionBusinessHours)) {
          totalHours += changelogMeta.resolutionBusinessHours;
          countTotal++;
        } else {
          const finalTime = times.cerrada || times.resuelta;
          if (finalTime && finalTime > createdTime) {
            totalHours += getBusinessMilliseconds(createdTime, finalTime) / (1000 * 60 * 60);
            countTotal++;
          }
        }
      }
    } catch (e) {
      console.log(`Failed to fetch bulk changelog`, e);
    }

    const toHours = (sum, cnt) => cnt > 0 ? (sum / cnt) / (1000 * 60 * 60) : 0;

    return {
      nuevoAnalisis: toHours(sumNuevoAnalisis, cntNuevoAnalisis),
      analisisCurso: toHours(sumAnalisisCurso, cntAnalisisCurso),
      cursoResuelta: toHours(sumCursoResuelta, cntCursoResuelta),
      resueltaCerrada: toHours(sumResueltaCerrada, cntResueltaCerrada),
      averageHours: countTotal > 0 ? (totalHours / countTotal) : 0,
      reopenedCount: bugsReopened
    };
  });

  resolver.define('getBugDetailsBatch', async ({ payload }) => {
    const { bugKeys } = payload;
    if (!bugKeys || !Array.isArray(bugKeys) || bugKeys.length === 0) return [];

    try {
      const uniqueBugKeys = Array.from(new Set(bugKeys.map(k => String(k || '').trim()).filter(Boolean)));
      const allIssues = [];
      for (let i = 0; i < uniqueBugKeys.length; i += 50) {
        const chunk = uniqueBugKeys.slice(i, i + 50);
        const jql = `key in (${chunk.map(k => jqlQuote(k)).join(',')})`;
        const response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
          method: 'POST',
          headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jql,
            fields: ['summary', 'priority', 'status', 'assignee', 'resolution'],
            maxResults: chunk.length
          })
        });
        if (response.ok) {
          const data = await response.json();
          allIssues.push(...(data.issues || data.values || []));
        } else {
          console.error("Error fetching bugs", await response.text());
        }
        if (i + 50 < uniqueBugKeys.length) {
          await new Promise(r => setTimeout(r, 80));
        }
      }

      return allIssues.map(issue => ({
        key: issue.key,
        summary: issue.fields?.summary,
        priority: issue.fields?.priority?.name || 'N/A',
        status: issue.fields?.status?.name || 'N/A',
        assignee: issue.fields?.assignee?.displayName || 'Unassigned',
        resolution: issue.fields?.resolution?.name || 'Unresolved'
      }));
    } catch (e) {
      console.error("Exception fetching bugs", e);
      return [];
    }
  });

  /**
   * v8.26.0 — Only AREX's English translation of a bug (light: one Jira read of two fields and one
   * property, as the user). The bug panel calls it every few seconds ONLY after the person asked
   * AREX for a translation, until it appears.
   */
  resolver.define('getBugTranslation', async ({ payload }) => {
    const key = String(payload?.issueKey || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) return { translation: null };
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=summary,description&properties=${TRANSLATION_PROP}`);
    if (!res.ok) return { translation: null };
    const data = await res.json();
    return { translation: currentTranslation(data.properties?.[TRANSLATION_PROP], data.fields?.summary, data.fields?.description) };
  });

  resolver.define('getBugFullDetails', async ({ payload }) => {
    try {
      const { issueIdOrKey } = payload;
      if (!issueIdOrKey) return null;

      // Fetch all relevant fields plus editmeta and transitions in parallel for fast in-app editing
      const [response, editMetaRes, transitionsRes, resolutionsRes] = await Promise.all([
        api.asUser().requestJira(
          route`/rest/api/3/issue/${issueIdOrKey}?expand=renderedFields,changelog,names,schema&properties=${TRANSLATION_PROP}`
        ),
        api.asUser().requestJira(
          route`/rest/api/3/issue/${issueIdOrKey}/editmeta`
        ).catch(() => null),
        api.asUser().requestJira(
          route`/rest/api/3/issue/${issueIdOrKey}/transitions?expand=transitions.fields`
        ).catch(() => null),
        api.asUser().requestJira(
          route`/rest/api/3/resolution`
        ).catch(() => null)
      ]);

      if (!response.ok) {
        console.warn(`[getBugFullDetails] Failed to fetch bug ${issueIdOrKey}:`, response.status);
        return null;
      }
      const data = await response.json();
      const f = data.fields || {};
      const rf = data.renderedFields || {};
      const fieldNamesMap = data.names || {};
      const changelogMeta = analyzeBugChangelog(data);

      // Parse editmeta, transitions, and resolutions
      const editMetaData = (editMetaRes && editMetaRes.ok) ? await editMetaRes.json().catch(() => ({})) : {};
      const editFields = editMetaData.fields || {};
      const transitionsData = (transitionsRes && transitionsRes.ok) ? await transitionsRes.json().catch(() => ({})) : {};
      const globalResolutions = (resolutionsRes && resolutionsRes.ok) ? await resolutionsRes.json().catch(() => ([])) : [];

      // Project info & project versions for fixVersions
      const projectKey = f.project?.key || (String(data.key || issueIdOrKey).includes('-') ? String(data.key || issueIdOrKey).split('-')[0] : '');
      const projectId = f.project?.id ? String(f.project.id) : '';
      let projectVersionsRaw = [];
      const projIdentifier = projectKey || projectId;
      if (projIdentifier) {
        try {
          const verRes = await api.asUser().requestJira(route`/rest/api/3/project/${projIdentifier}/versions`);
          if (verRes && verRes.ok) {
            const verJson = await verRes.json();
            if (Array.isArray(verJson)) projectVersionsRaw = verJson;
          }
        } catch (verErr) {
          console.warn(`[getBugFullDetails] Could not fetch versions for project ${projIdentifier}:`, verErr.message);
        }
      }

      const cf = resolveCustomFields(payload?.config);
      const defaultSevField = cf.bugSeverity || DEFAULT_CUSTOM_FIELDS.bugSeverity;
      const defaultEstDateField = cf.bugEstimatedDate || DEFAULT_CUSTOM_FIELDS.bugEstimatedDate;

      // Discover *Severity custom field ID & allowed options (strictly *Severity, NOT priority)
      let severityFieldId = defaultSevField;
      for (const [fKey, fMeta] of Object.entries(editFields)) {
        const mName = String(fMeta?.name || '').trim();
        if (/^\*?severity$/i.test(mName) || /^\*?severidad$/i.test(mName) || mName.toLowerCase().includes('severity') || mName.toLowerCase().includes('severidad')) {
          severityFieldId = fKey;
          break;
        }
      }
      if (severityFieldId === defaultSevField && !f[defaultSevField] && !editFields[defaultSevField]) {
        for (const [fKey, fLabel] of Object.entries(fieldNamesMap)) {
          const mName = String(fLabel || '').trim();
          if (/^\*?severity$/i.test(mName) || /^\*?severidad$/i.test(mName) || mName.toLowerCase().includes('severity') || mName.toLowerCase().includes('severidad')) {
            severityFieldId = fKey;
            break;
          }
        }
      }

      const sevAllowedRaw = editFields[severityFieldId]?.allowedValues || editFields[defaultSevField]?.allowedValues || editFields[DEFAULT_CUSTOM_FIELDS.bugSeverity]?.allowedValues || [];
      const severityOptions = sevAllowedRaw.length > 0
        ? sevAllowedRaw.map(opt => ({
            id: opt.id ? String(opt.id) : '',
            value: String(opt.value || opt.name || opt.label || '')
          })).filter(o => o.value)
        : [
            { id: '', value: 'Bloqueante' },
            { id: '', value: 'Crítico' },
            { id: '', value: 'Mayor' },
            { id: '', value: 'Medio' },
            { id: '', value: 'Menor' }
          ];

      // Discover Fecha Estimada custom field ID (strictly a DATE/DATETIME custom field, NOT duedate)
      const fieldSchemaMap = data.schema || {};
      const fieldTypeOf = (fKey) => editFields[fKey]?.schema?.type || fieldSchemaMap[fKey]?.type || null;
      const estDateCandidateIds = [];
      const addEstCandidate = (fKey) => {
        if (!fKey || fKey === 'duedate' || estDateCandidateIds.includes(fKey)) return;
        const t = fieldTypeOf(fKey);
        if (t && !isDateFieldType(t)) return; // a known non-date field is never a candidate
        estDateCandidateIds.push(fKey);
      };
      addEstCandidate(defaultEstDateField);
      for (const [fKey, fMeta] of Object.entries(editFields)) {
        if (isEstDateFieldName(fMeta?.name)) addEstCandidate(fKey);
      }
      for (const [fKey, fLabel] of Object.entries(fieldNamesMap)) {
        if (isEstDateFieldName(fLabel)) addEstCandidate(fKey);
      }
      addEstCandidate(DEFAULT_CUSTOM_FIELDS.bugEstimatedDate);
      // The configured field wins whenever this bug has it (even if empty); only when it does
      // not exist on the bug do we fall back to another clearly-named date field.
      const configuredExists = Object.prototype.hasOwnProperty.call(f, defaultEstDateField) || Boolean(editFields[defaultEstDateField]);
      const populatedEstFieldId = estDateCandidateIds.find(id => f[id] !== undefined && f[id] !== null && f[id] !== '');
      const estDateFieldId = (configuredExists && estDateCandidateIds.includes(defaultEstDateField))
        ? defaultEstDateField
        : (populatedEstFieldId || estDateCandidateIds[0] || defaultEstDateField);
      const estDateFieldType = fieldTypeOf(estDateFieldId);

      // Available project versions for fixVersions / versions
      const editFixVerAllowed = editFields.fixVersions?.allowedValues || [];
      const editAffVerAllowed = editFields.versions?.allowedValues || [];
      const verSeen = new Set();
      const availableVersions = [];
      for (const v of [...projectVersionsRaw, ...editFixVerAllowed, ...editAffVerAllowed]) {
        if (!v) continue;
        const vName = String(v.name || v.value || '').trim();
        if (!vName || verSeen.has(vName)) continue;
        verSeen.add(vName);
        availableVersions.push({
          id: v.id ? String(v.id) : '',
          name: vName,
          released: !!v.released,
          archived: !!v.archived
        });
      }

      // Available transitions for Status workflow
      const transitions = (transitionsData.transitions || []).map(t => ({
        id: String(t.id),
        name: t.name || t.to?.name || '',
        toStatus: t.to?.name || t.name || '',
        toCategory: t.to?.statusCategory?.key || '',
        hasResolutionField: !!(t.fields && t.fields.resolution)
      }));

      // Available resolutions (from editmeta, transitions, and global Jira resolutions)
      const resSeen = new Set();
      const resolutionOptions = [];
      const editResAllowed = editFields.resolution?.allowedValues || [];
      const transResAllowed = [];
      for (const t of (transitionsData.transitions || [])) {
        if (t.fields?.resolution?.allowedValues) {
          transResAllowed.push(...t.fields.resolution.allowedValues);
        }
      }
      for (const r of [...editResAllowed, ...transResAllowed, ...(Array.isArray(globalResolutions) ? globalResolutions : [])]) {
        if (!r) continue;
        const rName = String(r.name || r.value || '').trim();
        if (!rName || resSeen.has(rName)) continue;
        resSeen.add(rName);
        resolutionOptions.push({
          id: r.id ? String(r.id) : '',
          name: rName
        });
      }

      // 1. Description: rendered HTML or raw ADF (sanitize broken Jira server tags)
      const descriptionRendered = rf.description
        ? rf.description
            .replace(/URL validation failed/gi, '')
            .replace(/<span[^>]*class="[^"]*inline-card-resolving[^"]*"[^>]*>.*?<\/span>/gi, '')
            .replace(/<div[^>]*class="[^"]*media-card-error[^"]*"[^>]*>.*?<\/div>/gi, '')
        : null;
      const descriptionRaw = f.description || null;

      // 2. Attachments (categorized)
      const attachments = (f.attachment || []).map(att => ({
        id: att.id,
        filename: att.filename,
        size: att.size,
        mimeType: att.mimeType,
        created: att.created,
        author: att.author?.displayName || 'Usuario',
        content: att.content,
        thumbnail: att.thumbnail || null,
        isImage: (att.mimeType || '').startsWith('image/'),
        isVideo: (att.mimeType || '').startsWith('video/') || /\.(mp4|mov|webm|avi|mkv)$/i.test(att.filename)
      }));

      // 3. Comments (ordered newest first)
      const rawComments = f.comment?.comments || [];
      const renderedComments = rf.comment?.comments || [];
      const comments = rawComments.map((c, i) => {
        const rend = renderedComments[i] || {};
        return {
          id: c.id,
          author: {
            displayName: c.author?.displayName || 'Usuario',
            name: c.author?.name || '',
            avatarUrl: c.author?.avatarUrls?.['32x32'] || c.author?.avatarUrls?.['24x24'] || null
          },
          created: c.created,
          updated: c.updated,
          bodyRaw: c.body,
          bodyRendered: rend.body || null
        };
      }).reverse(); // Newest first!

      // 4. Versions: combine fixVersions and versions (affectsVersions) so any version shown in the table list or Jira is always displayed
      const affectsVersions = (f.versions || []).map(v => typeof v === 'object' ? (v.name || v.value || String(v)) : String(v)).filter(Boolean);
      const rawFixVersions = (f.fixVersions || []).map(v => typeof v === 'object' ? (v.name || v.value || String(v)) : String(v)).filter(Boolean);
      const combinedVersions = Array.from(new Set([...rawFixVersions, ...affectsVersions]));

      // 5. Environment
      let environmentText = null;
      if (rf.environment) environmentText = rf.environment;
      else if (typeof f.environment === 'string') environmentText = f.environment;
      else if (f.environment && typeof f.environment === 'object') environmentText = f.environment;
      // v8.16.0: bugs created by Test Pulse before the environment was copied to Jira's field
      // still show it, read from their description ("Ambiente: QA").
      const environmentPlainText = extractPlainTextFromEnv(f.environment, rf.environment) || envFromTestPulseDescription(f.description);

      // 6. Strict Fecha Estimada (custom field, NOT duedate) and *Severity (custom field, NOT priority)
      // Shown value comes ONLY from the chosen field, never from another candidate.
      const rawEstDateVal = (f[estDateFieldId] !== undefined && f[estDateFieldId] !== null && f[estDateFieldId] !== '')
        ? f[estDateFieldId]
        : null;
      const estResDate = rawEstDateVal
        ? (typeof rawEstDateVal === 'object' ? (rawEstDateVal.value || rawEstDateVal.name || String(rawEstDateVal)) : String(rawEstDateVal))
        : null;

      const rawSevObj = f[severityFieldId] || f[defaultSevField] || f[DEFAULT_CUSTOM_FIELDS.bugSeverity] || null;
      const sevDisplay = rawSevObj
        ? (typeof rawSevObj === 'object' ? (rawSevObj.value || rawSevObj.name || rawSevObj.label || 'Sin definir') : String(rawSevObj))
        : 'Sin definir';

      return {
        id: data.id,
        key: data.key,
        // v8.26.0: AREX's English translation, read in the same request (properties=…); null when
        // there is none or the Spanish title/description changed after it was made.
        translation: currentTranslation(data.properties?.[TRANSLATION_PROP], f.summary, f.description),
        projectId,
        projectKey,
        issueType: f.issuetype?.name || '',
        parent: f.parent ? {
          key: f.parent.key,
          summary: f.parent.fields?.summary || '',
          status: f.parent.fields?.status?.name || '',
          issueType: f.parent.fields?.issuetype?.name || ''
        } : null,
        summary: f.summary || '',
        descriptionRendered,
        descriptionRaw,
        attachments,
        comments,
        assignee: f.assignee ? {
          accountId: f.assignee.accountId || '',
          displayName: f.assignee.displayName || f.assignee.name || 'Sin asignar',
          avatarUrl: f.assignee.avatarUrls?.['32x32'] || f.assignee.avatarUrls?.['24x24'] || null,
          email: f.assignee.emailAddress || ''
        } : null,
        reporter: f.reporter ? {
          accountId: f.reporter.accountId || '',
          displayName: f.reporter.displayName || f.reporter.name || 'Sin especificar',
          avatarUrl: f.reporter.avatarUrls?.['32x32'] || f.reporter.avatarUrls?.['24x24'] || null,
          email: f.reporter.emailAddress || ''
        } : null,
        status: f.status?.name || 'Abierto',
        statusCategory: f.status?.statusCategory?.key || '',
        resolution: f.resolution?.name || '',
        priority: f.priority?.name || 'Media',
        priorityIcon: f.priority?.iconUrl || null,
        severity: sevDisplay,
        rawSeverity: rawSevObj,
        severityFieldId,
        severityOptions,
        estDateFieldId,
        estDateFieldType,
        estDateCandidateIds,
        versions: combinedVersions,
        fixVersions: combinedVersions,
        availableVersions,
        transitions,
        resolutionOptions,
        created: f.created,
        updated: f.updated,
        resolutiondate: f.resolutiondate || changelogMeta.lastTerminalAt || null,
        duedate: estResDate,
        estimatedResolutionDate: estResDate,
        environment: environmentText,
        environmentPlainText,
        labels: f.labels || [],
        ...changelogMeta,
        rawFields: f
      };
    } catch (e) {
      console.error("Error in getBugFullDetails:", e);
      return null;
    }
  });

  // Updates a specific field or workflow transition on a Bug issue directly from Test Pulse
  resolver.define('updateBugIssue', async ({ payload }) => {
    const runBugUpdate = async () => {
    try {
      const { issueIdOrKey, field, value, extra = {} } = payload || {};
      const cf = resolveCustomFields(payload?.config);
      if (!issueIdOrKey || !field) {
        return { error: 'Parámetros incompletos (issueIdOrKey, field).' };
      }

      // 1. Persona asignada (assignee)
      if (field === 'assignee') {
        const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/assignee`, {
          method: 'PUT',
          headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ accountId: value || null })
        });
        if (!res.ok) {
          const errText = summarizeJiraError(await res.text());
          return { error: `No se pudo actualizar el responsable (${res.status}): ${errText}` };
        }
        return { success: true };
      }

      // 2. Estado (workflow transition)
      if (field === 'status') {
        const transId = payload.transitionId || extra.transitionId || value;
        const resName = payload.resolution || extra.resolution || null;
        const transitionBody = {
          transition: { id: String(transId) }
        };
        if (resName) {
          transitionBody.fields = {
            resolution: { name: String(resName) }
          };
        }
        let res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/transitions`, {
          method: 'POST',
          headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify(transitionBody)
        });
        // If the transition requires a resolution field (e.g. moving to Resuelta/Cerrada), supply a valid resolution automatically
        if (!res.ok) {
          const transMetaRes = await api.asUser().requestJira(
            route`/rest/api/3/issue/${issueIdOrKey}/transitions?expand=transitions.fields`
          ).catch(() => null);
          if (transMetaRes && transMetaRes.ok) {
            const transMetaData = await transMetaRes.json().catch(() => ({}));
            const matchingTrans = (transMetaData.transitions || []).find(t => String(t.id) === String(transId));
            if (matchingTrans && matchingTrans.fields && matchingTrans.fields.resolution) {
              const allowedRes = matchingTrans.fields.resolution.allowedValues || [];
              const fallbackRes = allowedRes[0]
                ? (allowedRes[0].id ? { id: String(allowedRes[0].id) } : { name: String(allowedRes[0].name || allowedRes[0].value) })
                : { name: 'Done' };
              res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/transitions`, {
                method: 'POST',
                headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  transition: { id: String(transId) },
                  fields: { resolution: resName ? { name: String(resName) } : fallbackRes }
                })
              });
            }
          }
        }
        if (!res.ok) {
          const errText = summarizeJiraError(await res.text());
          return { error: `No se pudo cambiar el estado (${res.status}): ${errText}` };
        }
        return { success: true };
      }

      // 3. Severidad (*Severity custom field, e.g. customfield_10238)
      if (field === 'severity') {
        const sevFieldId = payload.customFieldId || payload.fieldId || extra.customFieldId || extra.fieldId || cf.bugSeverity || DEFAULT_CUSTOM_FIELDS.bugSeverity;
        const optId = payload.optionId || extra.optionId || null;
        let payloadVal = null;
        if (value) {
          payloadVal = optId ? { id: String(optId) } : { value: String(value) };
        }
        let res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
          method: 'PUT',
          headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: { [sevFieldId]: payloadVal } })
        });
        // Fallback if Jira expects { value } instead of { id } or plain string
        if (!res.ok && value) {
          res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
            method: 'PUT',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { [sevFieldId]: { value: String(value) } } })
          });
        }
        if (!res.ok && value) {
          res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
            method: 'PUT',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { [sevFieldId]: String(value) } })
          });
        }
        if (!res.ok) {
          const errText = summarizeJiraError(await res.text());
          return { error: `No se pudo actualizar *Severity (${res.status}): ${errText}` };
        }
        return { success: true };
      }

      // 4. Versiones afectadas (fixVersions + sync with versions so list and Jira match)
      if (field === 'fixVersions') {
        const verArray = Array.isArray(value)
          ? value.filter(Boolean).map(v => {
              if (typeof v === 'object') {
                return v.id ? { id: String(v.id) } : { name: String(v.name || v.value) };
              }
              return { name: String(v) };
            })
          : [];
        let res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
          method: 'PUT',
          headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: { fixVersions: verArray, versions: verArray } })
        });
        if (!res.ok) {
          const resFix = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
            method: 'PUT',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { fixVersions: verArray } })
          });
          const resAff = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
            method: 'PUT',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { versions: verArray } })
          });
          if (resFix.ok || resAff.ok) {
            return { success: true };
          }
          const errText = summarizeJiraError(await resFix.text().catch(() => ''));
          return { error: `No se pudo actualizar Versiones afectadas (${resFix.status}): ${errText}` };
        }
        return { success: true };
      }

      // 5. Fecha Estimada (custom field customfield_12695 by default, NOT duedate)
      if (field === 'estimatedDate') {
        const primaryFieldId = payload.customFieldId || payload.fieldId || extra.customFieldId || extra.fieldId || cf.bugEstimatedDate || DEFAULT_CUSTOM_FIELDS.bugEstimatedDate;
        const candidateIdsFromPayload = Array.isArray(payload.candidateFieldIds) ? payload.candidateFieldIds : [];
        const cleanDate = value && String(value).trim() ? String(value).trim().slice(0, 10) : null;

        const candidateFieldIds = [];
        for (const cid of [primaryFieldId, ...candidateIdsFromPayload, cf.bugEstimatedDate, DEFAULT_CUSTOM_FIELDS.bugEstimatedDate]) {
          if (cid && cid !== 'duedate' && !candidateFieldIds.includes(cid)) {
            candidateFieldIds.push(cid);
          }
        }

        // Use each field's real type: DATETIME fields get 12:00 UTC (same day in Mexico),
        // DATE fields get the bare date. Unknown or non-date fields are never written.
        const { types: fieldTypes, names: fieldNames } = await getFieldTypeMap();
        const typeOf = (fId) => (fId === primaryFieldId && payload.fieldType) ? payload.fieldType : (fieldTypes[fId] || null);

        const tryUpdateDateOnField = async (fId) => {
          const fType = typeOf(fId);
          if (fType && !isDateFieldType(fType)) return null; // e.g. a number field named "Estimated…"
          return api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
            method: 'PUT',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { [fId]: toEstDateFieldValue(cleanDate, fType) } })
          });
        };

        let lastRes = null;
        for (const fId of candidateFieldIds) {
          const r = await tryUpdateDateOnField(fId);
          if (!r) continue;
          lastRes = r;
          if (r.ok) {
            return { success: true, updatedFieldId: fId, fieldType: typeOf(fId) };
          }
        }

        // Last resort: other DATE/DATETIME custom fields whose name clearly means estimated solution date.
        const matchingCustomFields = Object.keys(fieldTypes).filter(fId =>
          fId.startsWith('customfield_') &&
          isDateFieldType(fieldTypes[fId]) &&
          isEstDateFieldName(fieldNames[fId]) &&
          !candidateFieldIds.includes(fId)
        );
        for (const fId of matchingCustomFields) {
          const r = await tryUpdateDateOnField(fId);
          if (!r) continue;
          lastRes = r;
          if (r.ok) {
            return { success: true, updatedFieldId: fId, fieldType: typeOf(fId) };
          }
        }

        const errText = lastRes ? summarizeJiraError(await lastRes.text().catch(() => '')) : 'Campo no disponible en pantalla de edición';
        return { error: `No se pudo actualizar Fecha Estimada (${lastRes ? lastRes.status : 400}). Verifica que el campo Fecha Estimada esté en la pantalla de Editar del Bug en Jira: ${errText}` };
      }

      // 6. Ambiente / entorno (environment)
      if (field === 'environment') {
        const trimmed = value && String(value).trim() ? String(value).trim() : '';
        const adfEnv = trimmed
          ? {
              type: 'doc',
              version: 1,
              content: trimmed.split('\n').map(line => ({
                type: 'paragraph',
                content: line.trim() ? [{ type: 'text', text: line }] : []
              }))
            }
          : null;
        let res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
          method: 'PUT',
          headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: { environment: adfEnv } })
        });
        if (!res.ok && trimmed) {
          res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
            method: 'PUT',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { environment: trimmed } })
          });
        }
        if (!res.ok) {
          const errText = summarizeJiraError(await res.text());
          return { error: `No se pudo actualizar el ambiente (${res.status}): ${errText}` };
        }
        return { success: true };
      }

      // 7. Resolución (resolution)
      if (field === 'resolution') {
        const resId = payload.resolutionId || extra.resolutionId || null;
        const currentStatus = payload.currentStatus || extra.currentStatus || '';
        const cleanResName = value && String(value).trim() && String(value) !== 'Sin resolver' ? String(value).trim() : null;
        const resPayload = cleanResName
          ? (resId ? { id: String(resId) } : { name: cleanResName })
          : null;

        let res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
          method: 'PUT',
          headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: { resolution: resPayload } })
        });
        if (!res.ok && cleanResName) {
          res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
            method: 'PUT',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { resolution: { name: cleanResName } } })
          });
        }
        if (!res.ok && cleanResName) {
          const transRes = await api.asUser().requestJira(
            route`/rest/api/3/issue/${issueIdOrKey}/transitions?expand=transitions.fields`
          ).catch(() => null);
          if (transRes && transRes.ok) {
            const transData = await transRes.json().catch(() => ({}));
            const allTrans = transData.transitions || [];
            const transWithResField = allTrans.filter(t => t.fields && t.fields.resolution);
            const candidateTransitions = transWithResField.length > 0
              ? transWithResField
              : allTrans.filter(t => {
                  const toName = String(t.to?.name || t.name || '').toLowerCase();
                  return (
                    t.to?.name === currentStatus ||
                    t.to?.statusCategory?.key === 'done' ||
                    toName.includes('resuelta') ||
                    toName.includes('resuelto') ||
                    toName.includes('resolved') ||
                    toName.includes('validaci') ||
                    toName.includes('validation') ||
                    toName.includes('cerrada') ||
                    toName.includes('cerrado') ||
                    toName.includes('done') ||
                    toName.includes('listo')
                  );
                });
            const chosenTrans =
              candidateTransitions.find(t => String(t.to?.name || '').toLowerCase() === String(currentStatus).toLowerCase()) ||
              candidateTransitions[0];

            if (chosenTrans) {
              let tExec = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/transitions`, {
                method: 'POST',
                headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  transition: { id: String(chosenTrans.id) },
                  fields: { resolution: resId ? { id: String(resId) } : { name: cleanResName } }
                })
              });
              if (!tExec.ok && resId) {
                tExec = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/transitions`, {
                  method: 'POST',
                  headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    transition: { id: String(chosenTrans.id) },
                    fields: { resolution: { name: cleanResName } }
                  })
                });
              }
              if (tExec.ok) {
                return { success: true };
              }
            }
          }
        }
        if (!res.ok) {
          const errText = summarizeJiraError(await res.text());
          return { error: `No se pudo actualizar la resolución (${res.status}). Verifica que el campo Resolución esté en la pantalla de edición o transición de Jira: ${errText}` };
        }
        return { success: true };
      }

      return { error: `Campo no soportado: ${field}` };
    } catch (e) {
      console.error('[updateBugIssue] Error:', e);
      return { error: e.message || 'Error inesperado actualizando el bug.' };
    }
    };
    const result = await runBugUpdate();
    if (result && result.success) {
      await invalidateProjectReportCache();
    }
    return result;
  });

  // Adds a comment to a Bug issue and optionally uploads attached files / screenshots in a single action
  resolver.define('addBugComment', async ({ payload }) => {
    try {
      const { issueIdOrKey, text = '', commentText = '', files = [] } = payload || {};
      if (!issueIdOrKey) {
        return { error: 'Falta issueIdOrKey.' };
      }
      const cleanText = String(commentText || text || '').trim();
      const fileList = Array.isArray(files) ? files : [];
      if (!cleanText && fileList.length === 0) {
        return { error: 'Escribe un comentario o adjunta al menos un archivo.' };
      }

      // 1. Upload any attached files / screenshots to the Jira bug
      const uploadedAttachments = [];
      for (const fileItem of fileList) {
        if (!fileItem || !fileItem.base64Data) continue;
        const safeFilename = (fileItem.filename || `captura_${Date.now()}.png`).replace(/["\r\n]/g, '_');
        const boundary = '----ForgeBugUploadBoundary' + Math.random().toString(36).substring(2);
        const fileBuffer = Buffer.from(fileItem.base64Data, 'base64');
        const header = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeFilename}"\r\nContent-Type: ${fileItem.mimeType || 'application/octet-stream'}\r\n\r\n`;
        const footer = `\r\n--${boundary}--\r\n`;
        const bodyBuffer = Buffer.concat([
          Buffer.from(header, 'utf-8'),
          fileBuffer,
          Buffer.from(footer, 'utf-8')
        ]);

        const upRes = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/attachments`, {
          method: 'POST',
          headers: {
            'Accept': 'application/json',
            'X-Atlassian-Token': 'no-check',
            'Content-Type': `multipart/form-data; boundary=${boundary}`
          },
          body: bodyBuffer
        });

        if (upRes.ok) {
          const upData = await upRes.json().catch(() => []);
          const attObj = Array.isArray(upData) ? upData[0] : upData;
          if (attObj && attObj.id) {
            uploadedAttachments.push({
              id: String(attObj.id),
              filename: attObj.filename || safeFilename,
              size: attObj.size || fileBuffer.length,
              mimeType: attObj.mimeType || fileItem.mimeType || 'application/octet-stream'
            });
          }
        } else {
          const errTxt = await upRes.text().catch(() => '');
          console.warn(`[addBugComment] Failed to upload ${safeFilename}:`, upRes.status, errTxt);
        }
      }

      // 2. Build ADF comment body (paragraphs for text + attachment tokens for inline preview in Test Pulse)
      const adfContent = [];
      if (cleanText) {
        const lines = cleanText.split('\n');
        for (const line of lines) {
          adfContent.push({
            type: 'paragraph',
            content: line.trim() ? [{ type: 'text', text: line }] : []
          });
        }
      }
      if (uploadedAttachments.length > 0) {
        for (const att of uploadedAttachments) {
          adfContent.push({
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: `📎 [Evidencia adjunta: ${att.filename} (#${att.id})]`,
                marks: [{ type: 'strong' }]
              }
            ]
          });
        }
      }

      if (adfContent.length > 0) {
        const commRes = await api.asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/comment`, {
          method: 'POST',
          headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            body: {
              type: 'doc',
              version: 1,
              content: adfContent
            }
          })
        });
        if (!commRes.ok) {
          const errTxt = summarizeJiraError(await commRes.text());
          return { error: `No se pudo publicar el comentario (${commRes.status}): ${errTxt}` };
        }
      }

      return {
        success: true,
        uploadedAttachments
      };
    } catch (e) {
      console.error('[addBugComment] Error:', e);
      return { error: e.message || 'Error al guardar comentario en el bug.' };
    }
  });
}
