const db = require('../config/db');
const { projectScope } = require('./scope');

const IST_TODAY = "(NOW() AT TIME ZONE 'Asia/Kolkata')::date";
const NO_REASON = 'No reason given';

// Every delayed task (past its deadline and not completed) the user may see, with the latest
// remark and the latest reason chosen from the dropdown. Archived projects are left out.
// A Coordinator sees only their own tasks.
const loadDelayedTasks = async (user, projectId = null) => {
  let scope;
  if (user.role === 'Coordinator') scope = { sql: 't.task_assigned_to = $1', params: [user.user_id] };
  else scope = projectScope(user, 1);
  const params = [...scope.params];
  let extra = '';
  if (projectId) { params.push(projectId); extra = ` AND t.project_id = $${params.length}`; }

  const { rows } = await db.query(
    `SELECT t.task_id, t.task_title, t.task_priority, COALESCE(t.task_status, 'Pending') AS task_status,
            t.deadline::text AS deadline, (${IST_TODAY} - t.deadline) AS days_overdue,
            p.pro_id, p.pro_title, p.pro_domain, u.user_name AS assigned_to_name,
            lr.remark_reason AS latest_reason, lt.remark_text AS latest_remark,
            COALESCE(lt.remark_created_at, lr.remark_created_at) AS latest_remark_at,
            (SELECT COUNT(*)::int FROM task_remarks r1 WHERE r1.remark_task_id = t.task_id) AS remark_count
       FROM tasks t
       JOIN projects p ON p.pro_id = t.project_id
       LEFT JOIN users u ON u.user_id = t.task_assigned_to
       LEFT JOIN LATERAL (SELECT r.remark_reason, r.remark_created_at FROM task_remarks r
                           WHERE r.remark_task_id = t.task_id AND r.remark_reason IS NOT NULL
                           ORDER BY r.remark_created_at DESC, r.remark_id DESC LIMIT 1) lr ON true
       LEFT JOIN LATERAL (SELECT r.remark_text, r.remark_created_at FROM task_remarks r
                           WHERE r.remark_task_id = t.task_id
                           ORDER BY r.remark_created_at DESC, r.remark_id DESC LIMIT 1) lt ON true
      WHERE p.pro_is_archived = false AND ${scope.sql}${extra}
        AND t.deadline IS NOT NULL AND t.deadline < ${IST_TODAY}
        AND COALESCE(t.task_status, 'Pending') <> 'Completed'
      ORDER BY t.deadline ASC, t.task_id
      LIMIT 2000`,
    params);
  return rows;
};

// [{ reason, count }] with the most common first. A task with no reason counts as "No reason given".
const reasonCounts = (rows) => {
  const m = new Map();
  for (const r of rows) {
    const k = r.latest_reason || NO_REASON;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
};

module.exports = { loadDelayedTasks, reasonCounts, NO_REASON };
