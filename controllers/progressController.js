const db = require('../config/db');
const { projectScope } = require('../utils/scope');
const { loadDelayedTasks, reasonCounts, NO_REASON } = require('../utils/delayed');
const parseId = (v) => {
const n = Number(v);
return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};
const pct = (done, total) => (total ? Math.round((done * 100) / total) : 0);
// Task counts for one project. Used by both endpoints.
const COUNTS = `
COUNT(t.task_id)::int AS total_tasks,
COUNT(t.task_id) FILTER (WHERE t.task_status = 'Completed')::int AS completed_tasks,
COUNT(t.task_id) FILTER (WHERE t.task_status = 'In_Progress')::int AS in_progress_tasks,
COUNT(t.task_id) FILTER (WHERE COALESCE(t.task_status,'Pending') = 'Pending')::int AS pending_tasks,
COUNT(t.task_id) FILTER (WHERE COALESCE(t.task_status,'Pending') <> 'Completed'
AND t.deadline < (NOW() AT TIME ZONE 'Asia/Kolkata')::date)::int AS delayed_tasks`;
const PROJECT_COLS = `
p.pro_id, p.pro_title, p.pro_status,
p.start_date::text AS start_date, p.end_date::text AS end_date,
COALESCE(p.pro_status <> 'Completed' AND p.end_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date, false) AS project_overdue`;
const withPercentage = (r) => ({ ...r, completion_percentage: pct(r.completed_tasks, r.total_tasks) });
// GET /api/progress -> every project you may see, with % complete
const listProgress = async (req, res) => {
try {
const scope = projectScope(req.user, 1);
const { rows } = await db.query(
`SELECT ${PROJECT_COLS}, ${COUNTS}
FROM projects p
LEFT JOIN tasks t ON t.project_id = p.pro_id
WHERE p.pro_is_archived = false AND ${scope.sql}
GROUP BY p.pro_id
ORDER BY p.pro_updated_at DESC`,
scope.params
);
res.json({ success: true, projects: rows.map(withPercentage) });
} catch (error) {
console.error('List Progress Error:', error);
res.status(500).json({ success: false, message: 'Internal server error' });
}
};
// GET /api/progress/delayed?project_id=&reason=
// Overview of all delayed tasks with the reason and remark behind each, plus how many tasks
// each reason accounts for (the "common issues"). reason=<name> narrows the list; reason=NONE shows
// tasks with no reason given. The counts always cover every delayed task.
const getDelayed = async (req, res) => {
  try {
    let projectId = null;
    if (req.query.project_id !== undefined) {
      projectId = parseId(req.query.project_id);
      if (!projectId) return res.status(400).json({ success: false, message: 'project_id must be a number' });
    }
    const all = await loadDelayedTasks(req.user, projectId);
    const reasons = reasonCounts(all);
    let tasks = all;
    const want = typeof req.query.reason === 'string' ? req.query.reason.trim() : '';
    if (want) {
      const w = want.toUpperCase() === 'NONE' ? NO_REASON.toLowerCase() : want.toLowerCase();
      tasks = all.filter((t) => (t.latest_reason || NO_REASON).toLowerCase() === w);
    }
    res.json({ success: true, total_delayed: all.length, count: tasks.length, reasons, tasks });
  } catch (error) {
    console.error('Delayed Overview Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

// GET /api/progress/:id -> one project: % complete + completed / pending / delayed task lists
const getProgress = async (req, res) => {
try {
const id = parseId(req.params.id);
if (!id) return res.status(400).json({ success: false, message: 'Invalid project id' });
const scope = projectScope(req.user, 2);
const proj = await db.query(
`SELECT ${PROJECT_COLS}, ${COUNTS}
FROM projects p
LEFT JOIN tasks t ON t.project_id = p.pro_id
WHERE p.pro_id = $1 AND p.pro_is_archived = false AND ${scope.sql}
GROUP BY p.pro_id`,
[id, ...scope.params]
);
if (!proj.rows[0]) return res.status(404).json({ success: false, message: 'Project not found' });
// A Coordinator only sees their own tasks in the lists (same rule as the Tasks module).
const params = [id];
let taskFilter = '';
if (req.user.role === 'Coordinator') { params.push(req.user.user_id); taskFilter = ' AND t.task_assigned_to = $2'; }
const tasks = await db.query(
`SELECT t.task_id, t.task_title, t.task_status, t.task_priority,
t.deadline::text AS deadline, u.user_name AS assigned_to_name,
(SELECT r.remark_reason FROM task_remarks r WHERE r.remark_task_id = t.task_id AND r.remark_reason IS NOT NULL
ORDER BY r.remark_created_at DESC, r.remark_id DESC LIMIT 1) AS latest_reason,
(SELECT r.remark_text FROM task_remarks r WHERE r.remark_task_id = t.task_id
ORDER BY r.remark_created_at DESC, r.remark_id DESC LIMIT 1) AS latest_remark,
(SELECT COUNT(*)::int FROM task_remarks r WHERE r.remark_task_id = t.task_id) AS remark_count,
CASE WHEN COALESCE(t.task_status,'Pending') <> 'Completed' AND t.deadline < (NOW() AT TIME ZONE 'Asia/Kolkata')::date
THEN (NOW() AT TIME ZONE 'Asia/Kolkata')::date - t.deadline END AS days_overdue
FROM tasks t LEFT JOIN users u ON u.user_id = t.task_assigned_to
WHERE t.project_id = $1${taskFilter}
ORDER BY t.deadline ASC NULLS LAST, t.task_id`,
params
);
res.json({
success: true,
progress: withPercentage(proj.rows[0]),
completed_tasks: tasks.rows.filter((t) => t.task_status === 'Completed'),
pending_tasks: tasks.rows.filter((t) => (t.task_status || 'Pending') !== 'Completed'), // Pending + In_Progress
delayed_tasks: tasks.rows.filter((t) => t.days_overdue !== null),
});
} catch (error) {
console.error('Get Progress Error:', error);
res.status(500).json({ success: false, message: 'Internal server error' });
}
};
module.exports = { listProgress, getProgress, getDelayed };
