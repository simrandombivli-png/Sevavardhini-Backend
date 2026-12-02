const db = require('../config/db');
const { projectScope } = require('../utils/scope');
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
// Shared project query (one row per project, with task counts).
const PROJECT_REPORT_SQL = `
SELECT p.pro_id, p.pro_title, p.pro_domain, p.pro_funder, p.pro_status,
p.start_date::text AS start_date, p.end_date::text AS end_date,
CASE WHEN p.start_date IS NOT NULL AND p.end_date IS NOT NULL
THEN (p.end_date - p.start_date) + 1 END AS duration_days,
m.user_name AS manager_name,
(SELECT string_agg(c.user_name, ', ' ORDER BY c.user_name)
FROM project_coordinators pc JOIN users c ON c.user_id = pc.coord_user_id
WHERE pc.coord_project_id = p.pro_id) AS coordinators,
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
{ key: 'pro_domain', label: 'Domain' }, { key: 'pro_funder', label: 'Funder' },
{ key: 'pro_status', label: 'Status' }, { key: 'start_date', label: 'Start Date' },
{ key: 'end_date', label: 'End Date' }, { key: 'duration_days', label: 'Duration (days)' },
{ key: 'manager_name', label: 'Project Manager' }, { key: 'coordinators', label: 'Coordinators' },
{ key: 'total_tasks', label: 'Total Tasks' }, { key: 'completed_tasks', label: 'Completed Tasks' },
{ key: 'pending_tasks', label: 'Pending Tasks' }, { key: 'completion_percentage', label: 'Completion %' },
];
const projectRows = async (user, extraWhere = '') => {
const scope = projectScope(user, 1);
const { rows } = await db.query(
`${PROJECT_REPORT_SQL}
WHERE p.pro_is_archived = false AND ${scope.sql} ${extraWhere}
ORDER BY p.pro_created_at DESC`,
scope.params
);
return rows.map((r) => ({ ...r, completion_percentage: pct(r.completed_tasks, r.total_tasks) }));
};
// GET /api/reports/project-summary
const projectSummary = async (req, res) => {
try {
const rows = await projectRows(req.user);
const byStatus = { Planning: 0, Ongoing: 0, Completed: 0 };
rows.forEach((r) => { byStatus[r.pro_status] = (byStatus[r.pro_status] || 0) + 1; });
reply(req, res, 'project-summary', PROJECT_COLUMNS, rows, { summary: { total_projects: rows.length, by_status: byStatus } });
} catch (e) { fail(res, e, 'Project Summary Report Error:'); }
};
// GET /api/reports/completed-projects
const completedProjects = async (req, res) => {
try {
const rows = await projectRows(req.user, "AND p.pro_status = 'Completed'");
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
THEN (NOW() AT TIME ZONE 'Asia/Kolkata')::date - t.deadline END AS days_overdue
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
];
reply(req, res, 'task-status', columns, rows, { summary });
} catch (e) { fail(res, e, 'Task Status Report Error:'); }
};
module.exports = { projectSummary, completedProjects, taskStatus };
