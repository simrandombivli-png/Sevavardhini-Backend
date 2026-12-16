const db = require('../config/db');
const { projectScope } = require('../utils/scope');
const { loadDelayedTasks, reasonCounts } = require('../utils/delayed');
const parseId = (v) => {
const n = Number(v);
return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};
const pct = (done, total) => (total ? Math.round((done * 100) / total) : 0);
const TASK_STATUSES = ['Pending', 'In_Progress', 'Completed'];
// ---- CSV export (?format=csv) ----
const toCsv = (columns, rows) => {
const esc = (v) => {
if (v === null || v === undefined) return '';
let s = String(v);
// stop Excel from running text that starts with = + - @ as a formula
if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const lines = [columns.map((c) => esc(c.label)).join(',')];
for (const r of rows) lines.push(columns.map((c) => esc(r[c.key])).join(','));
return '\uFEFF' + lines.join('\r\n'); // BOM so Excel reads UTF-8 correctly
};
const reply = (req, res, name, columns, rows, extra = {}) => {
if (req.query.format === 'csv') {
res.setHeader('Content-Type', 'text/csv; charset=utf-8');
res.setHeader('Content-Disposition', `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
return res.send(toCsv(columns, rows));
}
res.json({ success: true, generated_at: new Date().toISOString(), ...extra, count: rows.length, rows });
};
const fail = (res, error, label) => {
console.error(label, error);
res.status(500).json({ success: false, message: 'Internal server error' });
};
// Optional filters shared by the project reports: ?domain= ?funder= ?location= ?partner=
// (partner=NA means projects with no partner). Pushes its values onto `params`; returns SQL starting with AND.
const clean1 = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const isNone = (v) => /^n\.?\/?a\.?$/i.test(v);
const projectFilterSql = (query, params) => {
  let sql = '';
  const d = clean1(query.domain), f = clean1(query.funder), l = clean1(query.location), pa = clean1(query.partner);
  if (d) { params.push(d); sql += ` AND lower(p.pro_domain) = lower($${params.length})`; }
  if (f) { params.push(isNone(f) ? 'NA' : f); sql += ` AND lower(p.pro_funder) = lower($${params.length})`; }
  if (l) { params.push(`%${l.replace(/[\\%_]/g, '\\$&')}%`); sql += ` AND p.pro_location ILIKE $${params.length}`; }
  if (pa) {
    if (isNone(pa)) sql += ' AND NOT EXISTS (SELECT 1 FROM project_partners fz WHERE fz.pp_project_id = p.pro_id)';
    else {
      params.push(pa);
      sql += ` AND EXISTS (SELECT 1 FROM project_partners fz JOIN partner_organizations fo ON fo.partner_id = fz.pp_partner_id
                            WHERE fz.pp_project_id = p.pro_id AND lower(fo.partner_name) = lower($${params.length}))`;
    }
  }
  return sql;
};

// Shared project query (one row per project, with task counts).
const PROJECT_REPORT_SQL = `
SELECT p.pro_id, p.pro_title, p.pro_domain, p.pro_funder, p.pro_location, p.pro_details, p.pro_status,
p.start_date::text AS start_date, p.end_date::text AS end_date,
CASE WHEN p.start_date IS NOT NULL AND p.end_date IS NOT NULL
THEN (p.end_date - p.start_date) + 1 END AS duration_days,
m.user_name AS manager_name,
(SELECT string_agg(c.user_name, ', ' ORDER BY c.user_name)
FROM project_coordinators pc JOIN users c ON c.user_id = pc.coord_user_id
WHERE pc.coord_project_id = p.pro_id) AS coordinators,
(SELECT string_agg(o.partner_name, ', ' ORDER BY o.partner_name)
FROM project_partners pp JOIN partner_organizations o ON o.partner_id = pp.pp_partner_id
WHERE pp.pp_project_id = p.pro_id) AS partners,
tc.total_tasks, tc.completed_tasks, tc.pending_tasks,
p.pro_updated_at::date::text AS last_updated
FROM projects p
LEFT JOIN users m ON m.user_id = p.pro_managed_by
LEFT JOIN LATERAL (
SELECT COUNT(*)::int AS total_tasks,
COUNT(*) FILTER (WHERE task_status = 'Completed')::int AS completed_tasks,
COUNT(*) FILTER (WHERE COALESCE(task_status,'Pending') <> 'Completed')::int AS pending_tasks
FROM tasks WHERE project_id = p.pro_id) tc ON true`;
const PROJECT_COLUMNS = [
{ key: 'pro_id', label: 'Project ID' }, { key: 'pro_title', label: 'Project Title' },
{ key: 'pro_domain', label: 'Domain' }, { key: 'pro_funder', label: 'CSR / Funder' },
{ key: 'pro_location', label: 'Location' }, { key: 'partners', label: 'Partnering Organisations' },
{ key: 'pro_status', label: 'Status' }, { key: 'start_date', label: 'Start Date' },
{ key: 'end_date', label: 'End Date' }, { key: 'duration_days', label: 'Duration (days)' },
{ key: 'manager_name', label: 'Project Manager' }, { key: 'coordinators', label: 'Coordinators' },
{ key: 'total_tasks', label: 'Total Tasks' }, { key: 'completed_tasks', label: 'Completed Tasks' },
{ key: 'pending_tasks', label: 'Pending Tasks' }, { key: 'completion_percentage', label: 'Completion %' },
{ key: 'pro_details', label: 'Additional Details' },
];
const projectRows = async (user, query = {}, extraWhere = '') => {
const scope = projectScope(user, 1);
const params = [...scope.params];
const filters = projectFilterSql(query, params);
const { rows } = await db.query(
`${PROJECT_REPORT_SQL}
WHERE p.pro_is_archived = false AND ${scope.sql} ${extraWhere}${filters}
ORDER BY p.pro_created_at DESC`,
params
);
return rows.map((r) => ({ ...r, completion_percentage: pct(r.completed_tasks, r.total_tasks) }));
};
// GET /api/reports/project-summary
const projectSummary = async (req, res) => {
try {
const rows = await projectRows(req.user, req.query);
const byStatus = { Planning: 0, Ongoing: 0, Completed: 0 };
rows.forEach((r) => { byStatus[r.pro_status] = (byStatus[r.pro_status] || 0) + 1; });
reply(req, res, 'project-summary', PROJECT_COLUMNS, rows, { summary: { total_projects: rows.length, by_status: byStatus } });
} catch (e) { fail(res, e, 'Project Summary Report Error:'); }
};
// GET /api/reports/completed-projects
const completedProjects = async (req, res) => {
try {
const rows = await projectRows(req.user, req.query, "AND p.pro_status = 'Completed'");
reply(req, res, 'completed-projects', PROJECT_COLUMNS, rows, { summary: { total_completed: rows.length } });
} catch (e) { fail(res, e, 'Completed Projects Report Error:'); }
};
// GET /api/reports/task-status?project_id=&status=
const taskStatus = async (req, res) => {
try {
const scope = projectScope(req.user, 1);
const params = [...scope.params];
let where = `p.pro_is_archived = false AND ${scope.sql}`;
if (req.query.project_id !== undefined) {
const id = parseId(req.query.project_id);
if (!id) return res.status(400).json({ success: false, message: 'project_id must be a number' });
params.push(id); where += ` AND t.project_id = $${params.length}`;
}
if (req.query.status !== undefined) {
if (!TASK_STATUSES.includes(req.query.status)) {
return res.status(400).json({ success: false, message: `status must be one of: ${TASK_STATUSES.join(', ')}` });
}
params.push(req.query.status); where += ` AND t.task_status = $${params.length}`;
}
const { rows } = await db.query(
`SELECT t.task_id, p.pro_title, t.task_title, u.user_name AS assigned_to_name,
t.task_status, t.task_priority, t.deadline::text AS deadline,
CASE WHEN COALESCE(t.task_status,'Pending') <> 'Completed' AND t.deadline < (NOW() AT TIME ZONE 'Asia/Kolkata')::date
THEN (NOW() AT TIME ZONE 'Asia/Kolkata')::date - t.deadline END AS days_overdue,
(SELECT r.remark_reason FROM task_remarks r WHERE r.remark_task_id = t.task_id AND r.remark_reason IS NOT NULL
ORDER BY r.remark_created_at DESC, r.remark_id DESC LIMIT 1) AS delay_reason,
(SELECT r.remark_text FROM task_remarks r WHERE r.remark_task_id = t.task_id
ORDER BY r.remark_created_at DESC, r.remark_id DESC LIMIT 1) AS latest_remark
FROM tasks t
JOIN projects p ON p.pro_id = t.project_id
LEFT JOIN users u ON u.user_id = t.task_assigned_to
WHERE ${where}
ORDER BY p.pro_title, t.deadline ASC NULLS LAST, t.task_id
LIMIT 5000`,
params
);
const summary = { total: rows.length, Pending: 0, In_Progress: 0, Completed: 0, delayed: 0 };
rows.forEach((r) => { summary[r.task_status || 'Pending'] += 1; if (r.days_overdue !== null) summary.delayed += 1; });
const columns = [
{ key: 'task_id', label: 'Task ID' }, { key: 'pro_title', label: 'Project' },
{ key: 'task_title', label: 'Task' }, { key: 'assigned_to_name', label: 'Assigned To' },
{ key: 'task_status', label: 'Status' }, { key: 'task_priority', label: 'Priority' },
{ key: 'deadline', label: 'Deadline' }, { key: 'days_overdue', label: 'Days Overdue' },
{ key: 'delay_reason', label: 'Delay Reason' }, { key: 'latest_remark', label: 'Latest Remark' },
];
reply(req, res, 'task-status', columns, rows, { summary });
} catch (e) { fail(res, e, 'Task Status Report Error:'); }
};
// =====================================================================
// NEW REPORTS: by-domain, funders, monthly-activity, priority
// =====================================================================
const PROJECT_STATUSES = ['Planning', 'Ongoing', 'Completed'];
const PRIORITIES = ['Low', 'Medium', 'High'];
const IST_TODAY = "(NOW() AT TIME ZONE 'Asia/Kolkata')::date";

// true only for a real calendar date written like 2026-01-31
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && !Number.isNaN(Date.parse(v)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

// Reads ?status= ?priority= ?from= ?to= . Returns { error } or the cleaned values.
// Pass statusList = null when the report has no status filter.
const readFilters = (req, statusList) => {
  const { status, priority, from, to } = req.query;
  if (statusList && status !== undefined && !statusList.includes(status)) {
    return { error: `status must be one of: ${statusList.join(', ')}` };
  }
  if (priority !== undefined && !PRIORITIES.includes(priority)) {
    return { error: `priority must be one of: ${PRIORITIES.join(', ')}` };
  }
  if (from !== undefined && !isDate(from)) return { error: 'from must be a date like 2026-01-31' };
  if (to !== undefined && !isDate(to)) return { error: 'to must be a date like 2026-01-31' };
  if (from && to && from > to) return { error: 'from must not be after to' };
  return { status: statusList ? status : undefined, priority, from, to };
};

// Shared by the Domain and Funder reports: one row per group, with project and task counts.
// from / to filter on the project START date.
const groupedProjects = async (req, res, groupExpr, groupLabel, fileName, errLabel, opt = {}) => {
  try {
    const f = readFilters(req, PROJECT_STATUSES);
    if (f.error) return res.status(400).json({ success: false, message: f.error });

    const scope = projectScope(req.user, 1);
    const params = [...scope.params];
    let where = `p.pro_is_archived = false AND ${scope.sql}`;
    if (f.status) { params.push(f.status); where += ` AND p.pro_status = $${params.length}`; }
    if (f.from)   { params.push(f.from);   where += ` AND p.start_date >= $${params.length}`; }
    if (f.to)     { params.push(f.to);     where += ` AND p.start_date <= $${params.length}`; }
    where += projectFilterSql(req.query, params);

    const { rows } = await db.query(
      `SELECT ${groupExpr} AS group_name,
              ${opt.extraSelect || 'NULL::text'} AS project_titles,
              COUNT(*)::int AS total_projects,
              COUNT(*) FILTER (WHERE p.pro_status = 'Planning')::int  AS planning,
              COUNT(*) FILTER (WHERE p.pro_status = 'Ongoing')::int   AS ongoing,
              COUNT(*) FILTER (WHERE p.pro_status = 'Completed')::int AS completed,
              COALESCE(SUM(tc.total_tasks), 0)::int     AS total_tasks,
              COALESCE(SUM(tc.completed_tasks), 0)::int AS completed_tasks
         FROM projects p
         ${opt.joins || ''}
         LEFT JOIN LATERAL (
           SELECT COUNT(*)::int AS total_tasks,
                  COUNT(*) FILTER (WHERE task_status = 'Completed')::int AS completed_tasks
             FROM tasks WHERE project_id = p.pro_id) tc ON true
        WHERE ${where}
        GROUP BY 1
        ORDER BY total_projects DESC, group_name`,
      params
    );
    rows.forEach((r) => { r.completion_percentage = pct(r.completed_tasks, r.total_tasks); });

    const columns = [
      { key: 'group_name', label: groupLabel },
      ...(opt.extraSelect ? [{ key: 'project_titles', label: 'Projects' }] : []),
      { key: 'total_projects', label: 'Total Projects' },
      { key: 'planning', label: 'Planning' }, { key: 'ongoing', label: 'Ongoing' },
      { key: 'completed', label: 'Completed' }, { key: 'total_tasks', label: 'Total Tasks' },
      { key: 'completed_tasks', label: 'Completed Tasks' }, { key: 'completion_percentage', label: 'Task Completion %' },
    ];
    // a project with two partners is in two rows, so count each project once for the total
    let totalProjects = rows.reduce((a, r) => a + r.total_projects, 0);
    if (opt.joins) {
      const t = await db.query(`SELECT COUNT(DISTINCT p.pro_id)::int AS n FROM projects p ${opt.joins} WHERE ${where}`, params);
      totalProjects = t.rows[0].n;
    }
    const summary = { groups: rows.length, total_projects: totalProjects };
    reply(req, res, fileName, columns, rows, { summary });
  } catch (e) { fail(res, e, errLabel); }
};

// GET /api/reports/by-domain?status=&from=&to=
const projectsByDomain = (req, res) =>
  groupedProjects(req, res, "COALESCE(NULLIF(btrim(p.pro_domain), ''), 'General')",
                  'Domain', 'projects-by-domain', 'Domain Report Error:');

// GET /api/reports/funders?status=&from=&to=
const funderReport = (req, res) =>
  groupedProjects(req, res, "COALESCE(NULLIF(btrim(p.pro_funder), ''), 'NA')",
                  'CSR / Funder', 'funder-report', 'Funder Report Error:');

// GET /api/reports/partners?status=&from=&to=&domain=&funder=&location=
// One row per partnering organisation: which projects it is on, and project and task counts.
// Projects with no partner are grouped under "NA".
const partnerReport = (req, res) =>
  groupedProjects(req, res, "COALESCE(o.partner_name, 'NA')", 'Partnering Organisation', 'partner-report',
                  'Partner Report Error:', {
    joins: `LEFT JOIN project_partners pp ON pp.pp_project_id = p.pro_id
            LEFT JOIN partner_organizations o ON o.partner_id = pp.pp_partner_id`,
    extraSelect: "string_agg(p.pro_title, ', ' ORDER BY p.pro_title)",
  });

// GET /api/reports/delay-reasons?project_id=
// The common issues: how many delayed tasks each reason accounts for, and which tasks.
const delayReasonReport = async (req, res) => {
  try {
    let projectId = null;
    if (req.query.project_id !== undefined) {
      projectId = parseId(req.query.project_id);
      if (!projectId) return res.status(400).json({ success: false, message: 'project_id must be a number' });
    }
    const tasks = await loadDelayedTasks(req.user, projectId);
    const rows = reasonCounts(tasks).map((r) => {
      const mine = tasks.filter((t) => (t.latest_reason || 'No reason given') === r.reason);
      return {
        reason: r.reason, delayed_tasks: r.count,
        projects: [...new Set(mine.map((t) => t.pro_title))].join(', '),
        tasks: mine.map((t) => t.task_title).join(', '),
      };
    });
    const columns = [
      { key: 'reason', label: 'Reason for Delay' }, { key: 'delayed_tasks', label: 'Delayed Tasks' },
      { key: 'projects', label: 'Projects' }, { key: 'tasks', label: 'Tasks' },
    ];
    reply(req, res, 'delay-reasons', columns, rows, { summary: { total_delayed: tasks.length } });
  } catch (e) { fail(res, e, 'Delay Reasons Report Error:'); }
};

// GET /api/reports/priority?priority=&status=&from=&to=
// Default: open tasks only (Pending + In_Progress), High first. from / to filter on the task DEADLINE.
const priorityReport = async (req, res) => {
  try {
    const f = readFilters(req, TASK_STATUSES);
    if (f.error) return res.status(400).json({ success: false, message: f.error });

    const scope = projectScope(req.user, 1);
    const params = [...scope.params];
    let where = `p.pro_is_archived = false AND ${scope.sql}`;
    if (f.status) { params.push(f.status); where += ` AND COALESCE(t.task_status, 'Pending') = $${params.length}`; }
    else where += " AND COALESCE(t.task_status, 'Pending') <> 'Completed'";
    if (f.priority) { params.push(f.priority); where += ` AND t.task_priority = $${params.length}`; }
    if (f.from)     { params.push(f.from);     where += ` AND t.deadline >= $${params.length}`; }
    if (f.to)       { params.push(f.to);       where += ` AND t.deadline <= $${params.length}`; }

    const { rows } = await db.query(
      `SELECT t.task_id, p.pro_title, t.task_title, u.user_name AS assigned_to_name,
              t.task_priority, COALESCE(t.task_status, 'Pending') AS task_status,
              t.deadline::text AS deadline,
              CASE WHEN COALESCE(t.task_status, 'Pending') <> 'Completed' AND t.deadline < ${IST_TODAY}
                   THEN ${IST_TODAY} - t.deadline END AS days_overdue
         FROM tasks t
         JOIN projects p ON p.pro_id = t.project_id
         LEFT JOIN users u ON u.user_id = t.task_assigned_to
        WHERE ${where}
        ORDER BY CASE t.task_priority WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END,
                 t.deadline ASC NULLS LAST, t.task_id
        LIMIT 5000`,
      params
    );

    const summary = { total: rows.length, High: 0, Medium: 0, Low: 0, overdue: 0 };
    rows.forEach((r) => {
      if (summary[r.task_priority] !== undefined) summary[r.task_priority] += 1;
      if (r.days_overdue !== null) summary.overdue += 1;
    });

    const columns = [
      { key: 'task_id', label: 'Task ID' }, { key: 'pro_title', label: 'Project' },
      { key: 'task_title', label: 'Task' }, { key: 'assigned_to_name', label: 'Assigned To' },
      { key: 'task_priority', label: 'Priority' }, { key: 'task_status', label: 'Status' },
      { key: 'deadline', label: 'Deadline' }, { key: 'days_overdue', label: 'Days Overdue' },
    ];
    reply(req, res, 'priority-report', columns, rows, { summary });
  } catch (e) { fail(res, e, 'Priority Report Error:'); }
};

// GET /api/reports/monthly-activity?from=&to=     (default: the last 12 months)
// One row per month: projects started, tasks created, tasks completed.
// "Completed" uses the task's last-updated month, because there is no completion-date column.
const monthlyActivity = async (req, res) => {
  try {
    const f = readFilters(req, null);
    if (f.error) return res.status(400).json({ success: false, message: f.error });

    const scope = projectScope(req.user, 1);
    const k = scope.params.length;
    const params = [...scope.params, f.from || null, f.to || null];
    const FROM = `COALESCE($${k + 1}::date, (date_trunc('month', NOW() AT TIME ZONE 'Asia/Kolkata') - interval '11 months')::date)`;
    const TO = `COALESCE($${k + 2}::date, 'infinity'::date)`;
    const taskMonth = (col, extra = '') => `
      SELECT date_trunc('month', t.${col} AT TIME ZONE 'Asia/Kolkata')::date AS m, COUNT(*)::int AS n
        FROM tasks t JOIN projects p ON p.pro_id = t.project_id
       WHERE p.pro_is_archived = false AND ${scope.sql} ${extra}
         AND (t.${col} AT TIME ZONE 'Asia/Kolkata')::date >= ${FROM}
         AND (t.${col} AT TIME ZONE 'Asia/Kolkata')::date <= ${TO}
       GROUP BY 1`;

    const { rows } = await db.query(
      `WITH created AS (${taskMonth('task_created_at')}),
            done AS (${taskMonth('task_updated_at', "AND t.task_status = 'Completed'")}),
            started AS (
              SELECT date_trunc('month', p.start_date::timestamp)::date AS m, COUNT(*)::int AS n
                FROM projects p
               WHERE p.pro_is_archived = false AND ${scope.sql} AND p.start_date IS NOT NULL
                 AND p.start_date >= ${FROM} AND p.start_date <= ${TO}
               GROUP BY 1)
       SELECT to_char(mm.m, 'YYYY-MM') AS month,
              COALESCE(s.n, 0) AS projects_started,
              COALESCE(c.n, 0) AS tasks_created,
              COALESCE(d.n, 0) AS tasks_completed
         FROM (SELECT m FROM created UNION SELECT m FROM done UNION SELECT m FROM started) mm
         LEFT JOIN started s ON s.m = mm.m
         LEFT JOIN created c ON c.m = mm.m
         LEFT JOIN done d ON d.m = mm.m
        ORDER BY mm.m`,
      params
    );

    const columns = [
      { key: 'month', label: 'Month' }, { key: 'projects_started', label: 'Projects Started' },
      { key: 'tasks_created', label: 'Tasks Created' }, { key: 'tasks_completed', label: 'Tasks Completed' },
    ];
    const sum = (key) => rows.reduce((a, r) => a + r[key], 0);
    reply(req, res, 'monthly-activity', columns, rows, {
      summary: { projects_started: sum('projects_started'), tasks_created: sum('tasks_created'), tasks_completed: sum('tasks_completed') },
    });
  } catch (e) { fail(res, e, 'Monthly Activity Report Error:'); }
};
module.exports = {
  projectSummary, completedProjects, taskStatus,
  projectsByDomain, funderReport, partnerReport, delayReasonReport, priorityReport, monthlyActivity,
};
