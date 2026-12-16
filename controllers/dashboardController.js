const db = require('../config/db');
const { projectScope } = require('../utils/scope');
const { loadDelayedTasks, reasonCounts } = require('../utils/delayed');
const buildSummary = async (user) => {
const ps = projectScope(user, 1);
const ts = user.role === 'Coordinator'
? { sql: 't.task_assigned_to = $1', params: [user.user_id] } // a coordinator counts only their own tasks
: ps;
const proj = await db.query(
`SELECT COUNT(*)::int AS total,
COUNT(*) FILTER (WHERE p.pro_status = 'Planning')::int AS planning,
COUNT(*) FILTER (WHERE p.pro_status = 'Ongoing')::int AS ongoing,
COUNT(*) FILTER (WHERE p.pro_status = 'Completed')::int AS completed
FROM projects p
WHERE p.pro_is_archived = false AND ${ps.sql}`, ps.params);
const tasks = await db.query(
`SELECT COUNT(*)::int AS total,
COUNT(*) FILTER (WHERE COALESCE(t.task_status,'Pending') = 'Pending')::int AS pending,
COUNT(*) FILTER (WHERE t.task_status = 'In_Progress')::int AS in_progress,
COUNT(*) FILTER (WHERE t.task_status = 'Completed')::int AS completed,
COUNT(*) FILTER (WHERE COALESCE(t.task_status,'Pending') <> 'Completed' AND t.deadline < (NOW() AT TIME ZONE 'Asia/Kolkata')::date)::int AS delayed
FROM tasks t JOIN projects p ON p.pro_id = t.project_id
WHERE p.pro_is_archived = false AND ${ts.sql}`, ts.params);
const recent = await db.query(
`SELECT p.pro_id, p.pro_title, p.pro_status, p.pro_updated_at
FROM projects p
WHERE p.pro_is_archived = false AND ${ps.sql}
ORDER BY p.pro_updated_at DESC LIMIT 5`, ps.params);
// Completed projects (for the "Completed Projects" section). A coordinator sees only their projects.
const done = await db.query(
`SELECT p.pro_id, p.pro_title, p.pro_domain, p.pro_funder, p.pro_location,
p.start_date::text AS start_date, p.end_date::text AS end_date, p.pro_updated_at,
(SELECT COUNT(*)::int FROM tasks x WHERE x.project_id = p.pro_id) AS total_tasks,
(SELECT COUNT(*)::int FROM tasks x WHERE x.project_id = p.pro_id AND x.task_status = 'Completed') AS completed_tasks
FROM projects p
WHERE p.pro_is_archived = false AND p.pro_status = 'Completed' AND ${ps.sql}
ORDER BY p.pro_updated_at DESC LIMIT 20`, ps.params);
const delayedRows = await loadDelayedTasks(user);
const pr = proj.rows[0], tk = tasks.rows[0];
return {
projects: { total: pr.total, active: pr.ongoing, planning: pr.planning, completed: pr.completed },
tasks: tk,
recentUpdates: recent.rows,
completedProjects: done.rows,
charts: {
projectsByStatus: [
{ label: 'Planning', count: pr.planning }, { label: 'Ongoing', count: pr.ongoing }, { label: 'Completed', count: pr.completed },
],
delayedByReason: reasonCounts(delayedRows).map((r) => ({ label: r.reason, count: r.count })),
tasksByStatus: [
{ label: 'Pending', count: tk.pending }, { label: 'In_Progress', count: tk.in_progress }, { label: 'Completed', count: tk.completed },
],
},
};
};


const getDashboardData = async (req, res) => {
  const { user_id, role } = req.user;

  try {
    let dashboardData = {};

    if (role === 'Admin') {
      // Admin sees overall metrics. Archived projects are counted separately,
      // and their tasks are left out of the task total.
      const { rows } = await db.query(
        `SELECT
           (SELECT COUNT(*) FROM users WHERE user_is_active = true)        AS total_users,
           (SELECT COUNT(*) FROM projects WHERE pro_is_archived = false)   AS total_projects,
           (SELECT COUNT(*) FROM projects WHERE pro_is_archived = true)    AS archived_projects,
           (SELECT COUNT(*) FROM tasks t
              JOIN projects p ON p.pro_id = t.project_id
             WHERE p.pro_is_archived = false)                              AS total_tasks`
      );

      dashboardData = {
        role: 'Admin',
        stats: {
          totalUsers: Number(rows[0].total_users),
          totalProjects: Number(rows[0].total_projects),
          totalArchivedProjects: Number(rows[0].archived_projects),
          totalTasks: Number(rows[0].total_tasks)
        }
      };
    } else if (role === 'Project_Manager') {
      // Manager sees only their own, non-archived projects and the tasks in them
      const projects = await db.query(
        `SELECT pro_id, pro_title, pro_domain, pro_status
           FROM projects
          WHERE pro_managed_by = $1 AND pro_is_archived = false`,
        [user_id]
      );

      const tasksCount = await db.query(
        `SELECT COUNT(t.task_id)
           FROM tasks t
           JOIN projects p ON t.project_id = p.pro_id
          WHERE p.pro_managed_by = $1 AND p.pro_is_archived = false`,
        [user_id]
      );

      dashboardData = {
        role: 'Project_Manager',
        managedProjects: projects.rows,
        stats: {
          totalManagedProjects: projects.rows.length,
          totalProjectTasks: Number(tasksCount.rows[0].count)
        }
      };
    } else {
      // Coordinator sees tasks assigned to them, from non-archived projects only
      const assignedTasks = await db.query(
        `SELECT t.task_id, t.task_title, t.task_status, t.task_priority, t.deadline, p.pro_title
           FROM tasks t
           JOIN projects p ON t.project_id = p.pro_id
          WHERE t.task_assigned_to = $1 AND p.pro_is_archived = false`,
        [user_id]
      );

      dashboardData = {
        role: 'Coordinator',
        assignedTasks: assignedTasks.rows,
        stats: {
          totalAssignedTasks: assignedTasks.rows.length
        }
      };
    }

    dashboardData.summary = await buildSummary(req.user);
    res.status(200).json({
      success: true,
      data: dashboardData
    });
  } catch (error) {
    console.error('Dashboard Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

module.exports = { getDashboardData };
