const projectScope = (user, n = 1) => {
if (user.role === 'Admin') return { sql: 'TRUE', params: [] };
if (user.role === 'Project_Manager') {
return { sql: `p.pro_managed_by = $${n}`, params: [user.user_id] };
}
return {
sql: `EXISTS (SELECT 1 FROM project_coordinators pc
WHERE pc.coord_project_id = p.pro_id AND pc.coord_user_id = $${n})`,
params: [user.user_id],
};
};
module.exports = { projectScope };
