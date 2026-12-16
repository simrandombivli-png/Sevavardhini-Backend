const db = require('../config/db');
const { isNone, cleanName, resolveName } = require('../utils/lookups');

// Keep this list in sync with the CHECK constraint on projects.pro_status in the database.
const STATUSES = ['Planning', 'Ongoing', 'Completed'];
// Fields an Admin or a Project Manager (on their own project) may change.
// Only an Admin may change the project manager (see updateProject).
const FIELDS = ['pro_title', 'pro_description', 'pro_domain', 'pro_status', 'start_date', 'end_date',
                'pro_funder', 'pro_location', 'pro_details'];

// ---------- validation ----------
const parseId = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};

const isoDate = (v) =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !isNaN(Date.parse(v)) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;

const parseProject = (b = {}, partial) => {
  const errors = [];
  const data = {};
  const has = (k) => b[k] !== undefined;

  if (!partial || has('pro_title')) {
    const v = typeof b.pro_title === 'string' ? b.pro_title.trim() : '';
    if (!v || v.length > 150) errors.push('pro_title is required (max 150 characters)');
    data.pro_title = v;
  }
  // CSR / funding company: optional. Empty or "N/A" is saved as "NA". A name that is not in the
  // dropdown list yet is added to it when the project is saved.
  if (has('pro_funder')) {
    if (b.pro_funder !== null && typeof b.pro_funder !== 'string') {
      errors.push('pro_funder must be text');
    } else {
      const v = b.pro_funder === null ? '' : cleanName(b.pro_funder);
      if (v.length > 150) errors.push('pro_funder must be at most 150 characters');
      data.pro_funder = !v || isNone(v) ? 'NA' : v;
    }
  }
  // Location is required when creating; if sent on update it cannot be empty
  if (!partial || has('pro_location')) {
    if (b.pro_location !== undefined && b.pro_location !== null && typeof b.pro_location !== 'string') {
      errors.push('pro_location must be text');
    } else {
      const v = b.pro_location == null ? '' : cleanName(b.pro_location);
      if (!v || v.length > 150) errors.push('pro_location is required (max 150 characters)');
      data.pro_location = v;
    }
  }
  if (has('pro_details')) {
    if (b.pro_details !== null && typeof b.pro_details !== 'string') {
      errors.push('pro_details must be text');
    } else {
      const v = b.pro_details === null ? '' : b.pro_details.trim();
      if (v.length > 2000) errors.push('pro_details must be at most 2000 characters');
      data.pro_details = v || null;
    }
  }
  // Partnering organisations (optional, several allowed). [] or ["N/A"] means none.
  if (has('partners')) {
    const arr = b.partners;
    if (!Array.isArray(arr) || arr.length > 30 || !arr.every((x) => typeof x === 'string' && cleanName(x).length <= 150)) {
      errors.push('partners must be a list of organisation names (up to 30, each at most 150 characters)');
    } else {
      const seen = new Map();
      for (const x of arr) {
        const n = cleanName(x);
        if (n && !isNone(n) && !seen.has(n.toLowerCase())) seen.set(n.toLowerCase(), n);
      }
      data.partners = [...seen.values()];
    }
  }
  if (has('pro_description')) {
    if (b.pro_description !== null && typeof b.pro_description !== 'string') {
      errors.push('pro_description must be text');
    } else {
      data.pro_description = b.pro_description === null ? null : b.pro_description.trim();
    }
  }
  if (has('pro_domain')) {
    const v = typeof b.pro_domain === 'string' ? b.pro_domain.trim() : '';
    if (!v || v.length > 100) errors.push('pro_domain must be 1 to 100 characters');
    data.pro_domain = v;
  }
  if (has('pro_status')) {
    if (!STATUSES.includes(b.pro_status)) errors.push(`pro_status must be one of: ${STATUSES.join(', ')}`);
    data.pro_status = b.pro_status;
  }
  for (const k of ['start_date', 'end_date']) {
    if (has(k)) {
      if (b[k] !== null && !isoDate(b[k])) errors.push(`${k} must be a valid date in YYYY-MM-DD format`);
      data[k] = b[k];
    }
  }
  if (data.start_date && data.end_date && data.end_date < data.start_date) {
    errors.push('end_date cannot be before start_date');
  }
  // The project manager: only an Admin chooses it (a Project Manager who creates a project is the manager)
  if (has('pro_managed_by')) {
    const n = parseId(b.pro_managed_by);
    if (!n) errors.push('pro_managed_by must be the user id of a Project Manager');
    else data.pro_managed_by = n;
  }
  if (has('coordinator_ids')) {
    const ids = b.coordinator_ids;
    if (!Array.isArray(ids) || !ids.every((n) => Number.isInteger(n) && n > 0 && n <= 2147483647)) {
      errors.push('coordinator_ids must be an array of user ids');
    } else {
      data.coordinator_ids = [...new Set(ids)];
    }
  }
  return { errors, data };
};

// ---------- helpers ----------
const PROJECT_SELECT = `
  SELECT p.pro_id, p.pro_title, p.pro_description, p.pro_domain, p.pro_status, p.pro_funder,
         p.pro_location, p.pro_details,
         p.start_date::text AS start_date, p.end_date::text AS end_date,
         CASE WHEN p.start_date IS NOT NULL AND p.end_date IS NOT NULL
              THEN (p.end_date - p.start_date + 1) END AS duration_days,
         p.pro_managed_by, m.user_name AS manager_name,
         p.pro_created_at, p.pro_updated_at, p.pro_archived_at,
         COALESCE((SELECT json_agg(json_build_object('user_id', c.user_id, 'user_name', c.user_name)
                                   ORDER BY c.user_name)
                     FROM project_coordinators pc JOIN users c ON c.user_id = pc.coord_user_id
                    WHERE pc.coord_project_id = p.pro_id), '[]') AS coordinators,
         COALESCE((SELECT json_agg(json_build_object('partner_id', o.partner_id, 'partner_name', o.partner_name)
                                   ORDER BY o.partner_name)
                     FROM project_partners pp JOIN partner_organizations o ON o.partner_id = pp.pp_partner_id
                    WHERE pp.pp_project_id = p.pro_id), '[]') AS partners
    FROM projects p
    LEFT JOIN users m ON m.user_id = p.pro_managed_by`;
// Ongoing first, then Planning, Completed last; newest first inside each group
const PROJECT_GROUP = ` ORDER BY CASE p.pro_status WHEN 'Ongoing' THEN 0 WHEN 'Planning' THEN 1 ELSE 2 END, p.pro_created_at DESC`;
const ARCHIVED_GROUP = ' ORDER BY p.pro_archived_at DESC';

// Which (non-archived) projects the logged-in role may see. Pushes its parameter onto `params`.
const scopeFor = (user, params) => {
  if (user.role === 'Admin') return '';
  params.push(user.user_id);
  const n = params.length;
  if (user.role === 'Project_Manager') return ` AND p.pro_managed_by = $${n}`;
  return ` AND EXISTS (SELECT 1 FROM project_coordinators x
                        WHERE x.coord_project_id = p.pro_id AND x.coord_user_id = $${n})`;
};

const fetchOne = async (id, user) => {
  const params = [id];
  const where = ` WHERE p.pro_id = $1 AND p.pro_is_archived = false${scopeFor(user, params)}`;
  const r = await db.query(PROJECT_SELECT + where + PROJECT_GROUP, params);
  return r.rows[0] || null;
};

const validManager = async (client, id) => {
  const r = await client.query(
    `SELECT 1 FROM users WHERE user_id = $1 AND role = 'Project_Manager' AND user_is_active = true`,
    [id]
  );
  return r.rowCount === 1;
};

const validCoordinators = async (client, ids) => {
  if (!ids.length) return true;
  const r = await client.query(
    `SELECT COUNT(*)::int AS n FROM users
      WHERE user_id = ANY($1::int[]) AND role = 'Coordinator' AND user_is_active = true`,
    [ids]
  );
  return r.rows[0].n === ids.length;
};

const setCoordinators = async (client, projectId, ids) => {
  await client.query('DELETE FROM project_coordinators WHERE coord_project_id = $1', [projectId]);
  if (ids.length) {
    await client.query(
      `INSERT INTO project_coordinators (coord_project_id, coord_user_id)
       SELECT $1, unnest($2::int[])`,
      [projectId, ids]
    );
  }
};

// Saves the project's partner list (names; new ones join the dropdown list). [] clears it.
const setPartners = async (client, projectId, names, userId) => {
  const ids = [];
  for (const n of names) ids.push((await resolveName(client, 'partners', n, userId)).id);
  await client.query('DELETE FROM project_partners WHERE pp_project_id = $1', [projectId]);
  if (ids.length) {
    await client.query(
      `INSERT INTO project_partners (pp_project_id, pp_partner_id)
       SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING`,
      [projectId, [...new Set(ids)]]);
  }
};

const audit = (client, userId, action, entityId, details) =>
  client.query(
    `INSERT INTO audit_logs (log_user_id, log_action, log_entity_type, log_entity_id, log_details)
     VALUES ($1, $2, 'project', $3, $4)`,
    [userId, action, entityId, JSON.stringify(details)]
  );

// Turns a database error into the right response. Only a CHECK violation (23514) is the
// user's fault, and the message depends on WHICH rule failed. Anything else is a real 500.
const handleError = (res, error, label) => {
  if (error.code === '23514') {
    let message = 'One of the values is not allowed';
    if (error.constraint === 'projects_dates_chk') message = 'end_date cannot be before start_date';
    else if (error.constraint === 'projects_pro_status_check') message = `pro_status must be one of: ${STATUSES.join(', ')}`;
    return res.status(400).json({ success: false, message });
  }
  console.error(`${label} Error:`, error);
  return res.status(500).json({ success: false, message: 'Internal server error' });
};

// ---------- handlers ----------
const listProjects = async (req, res) => {
  try {
    const params = [];
    let where = ' WHERE p.pro_is_archived = false' + scopeFor(req.user, params);

    const { status, q, domain, funder, location, partner } = req.query;
    const one = (v) => (typeof v === 'string' && v.trim() ? cleanName(v) : null);
    if (one(domain)) { params.push(one(domain)); where += ` AND lower(p.pro_domain) = lower($${params.length})`; }
    if (one(funder)) {
      params.push(isNone(one(funder)) ? 'NA' : one(funder));
      where += ` AND lower(p.pro_funder) = lower($${params.length})`;
    }
    if (one(location)) {
      params.push(`%${one(location).replace(/[\\%_]/g, '\\$&')}%`);
      where += ` AND p.pro_location ILIKE $${params.length}`;
    }
    // partner=<name> shows the projects that organisation is on; partner=NA shows projects with no partner
    if (one(partner)) {
      if (isNone(one(partner))) {
        where += ' AND NOT EXISTS (SELECT 1 FROM project_partners z WHERE z.pp_project_id = p.pro_id)';
      } else {
        params.push(one(partner));
        where += ` AND EXISTS (SELECT 1 FROM project_partners z JOIN partner_organizations zo ON zo.partner_id = z.pp_partner_id
                                WHERE z.pp_project_id = p.pro_id AND lower(zo.partner_name) = lower($${params.length}))`;
      }
    }
    if (status) {
      if (!STATUSES.includes(status)) {
        return res.status(400).json({ success: false, message: 'Invalid status filter' });
      }
      params.push(status);
      where += ` AND p.pro_status = $${params.length}`;
    }
    if (q && String(q).trim()) {
      params.push(`%${String(q).trim().replace(/[\\%_]/g, '\\$&')}%`);
      const n = params.length;
      where += ` AND (p.pro_title ILIKE $${n} OR p.pro_domain ILIKE $${n} OR p.pro_funder ILIKE $${n}
                 OR p.pro_location ILIKE $${n}
                 OR EXISTS (SELECT 1 FROM project_partners z2 JOIN partner_organizations zo2 ON zo2.partner_id = z2.pp_partner_id
                             WHERE z2.pp_project_id = p.pro_id AND zo2.partner_name ILIKE $${n})
                 OR EXISTS (SELECT 1 FROM project_coordinators y JOIN users yu ON yu.user_id = y.coord_user_id
                             WHERE y.coord_project_id = p.pro_id AND yu.user_name ILIKE $${n}))`;
    }

    const r = await db.query(PROJECT_SELECT + where + PROJECT_GROUP, params);
    res.json({ success: true, projects: r.rows });
  } catch (error) {
    handleError(res, error, 'List Projects');
  }
};

const getProject = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid project id' });
    const project = await fetchOne(id, req.user);
    if (!project) return res.status(404).json({ success: false, message: 'Project not found' });
    res.json({ success: true, project });
  } catch (error) {
    handleError(res, error, 'Get Project');
  }
};

// Admin only: archived projects (the only place they can be seen)
const listArchived = async (req, res) => {
  try {
    const r = await db.query(PROJECT_SELECT + ' WHERE p.pro_is_archived = true' + ARCHIVED_GROUP);
    res.json({ success: true, projects: r.rows });
  } catch (error) {
    handleError(res, error, 'List Archived');
  }
};

// Dropdown data for the "New project" / "Edit project" forms (coordinators: Admin and Project Manager; managers: Admin)
const listCoordinators = async (req, res) => {
  try {
    const r = await db.query(
      `SELECT user_id, user_name FROM users
        WHERE role = 'Coordinator' AND user_is_active = true ORDER BY user_name`
    );
    res.json({ success: true, coordinators: r.rows });
  } catch (error) {
    handleError(res, error, 'List Coordinators');
  }
};

const listManagers = async (req, res) => {
  try {
    const r = await db.query(
      `SELECT user_id, user_name FROM users
        WHERE role = 'Project_Manager' AND user_is_active = true ORDER BY user_name`
    );
    res.json({ success: true, managers: r.rows });
  } catch (error) {
    handleError(res, error, 'List Managers');
  }
};

// Admin or Project Manager. An Admin picks the Project Manager. When a Project Manager creates a
// project, they are its manager automatically. Either can pick the coordinators (Project Officers).
const createProject = async (req, res) => {
  const { errors, data } = parseProject(req.body, false);
  const isAdmin = req.user.role === 'Admin';
  if (isAdmin) {
    if (!data.pro_managed_by) errors.push('pro_managed_by must be the user id of a Project Manager');
  } else if (data.pro_managed_by && data.pro_managed_by !== req.user.user_id) {
    return res.status(403).json({ success: false, message: 'A Project Manager can only create projects for themselves' });
  } else {
    data.pro_managed_by = req.user.user_id;
  }
  if (errors.length) return res.status(400).json({ success: false, message: 'Validation failed', errors });
  const coordinatorIds = data.coordinator_ids || [];

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    if (!(await validManager(client, data.pro_managed_by))) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'pro_managed_by must be an active user with the Project Manager role' });
    }
    if (!(await validCoordinators(client, coordinatorIds))) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Every coordinator must be an active user with the Coordinator role' });
    }

    // Domain and CSR company: reuse the one in the list, or add it if it is new
    const domain = await resolveName(client, 'domains', data.pro_domain || 'General', req.user.user_id);
    const funder = await resolveName(client, 'funders', data.pro_funder || 'NA', req.user.user_id);

    const ins = await client.query(
      `INSERT INTO projects (pro_title, pro_description, pro_domain, pro_status,
                             start_date, end_date, pro_managed_by, pro_funder, pro_location, pro_details)
       VALUES ($1, $2, $3, COALESCE($4, 'Planning'), $5, $6, $7, $8, $9, $10)
       RETURNING pro_id`,
      [data.pro_title, data.pro_description ?? null, domain.name, data.pro_status ?? null,
       data.start_date ?? null, data.end_date ?? null, data.pro_managed_by, funder.name,
       data.pro_location ?? null, data.pro_details ?? null]
    );
    const id = ins.rows[0].pro_id;
    await setCoordinators(client, id, coordinatorIds);
    await setPartners(client, id, data.partners || [], req.user.user_id);
    await audit(client, req.user.user_id, 'CREATE', id, { pro_title: data.pro_title });
    await client.query('COMMIT');

    res.status(201).json({ success: true, project: await fetchOne(id, req.user) });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    handleError(res, error, 'Create Project');
  } finally {
    client.release();
  }
};

// Admin: any project, every detail, and may change the manager.
// Project Manager: every detail of their own projects (not the manager).
const updateProject = async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, message: 'Invalid project id' });

  const isAdmin = req.user.role === 'Admin';
  const body = req.body || {};
  if (!isAdmin && body.pro_managed_by !== undefined) {
    return res.status(403).json({ success: false, message: 'Only an Admin can change the project manager' });
  }

  const { errors, data } = parseProject(body, true);
  if (errors.length) return res.status(400).json({ success: false, message: 'Validation failed', errors });

  const sets = [];
  const params = [];
  const hasLookupChange = data.pro_domain !== undefined || data.pro_funder !== undefined;
  const allowed = isAdmin ? [...FIELDS, 'pro_managed_by'] : FIELDS; // fixed whitelist, so column names are safe
  for (const f of allowed) {
    if (f in data && f !== 'pro_domain' && f !== 'pro_funder') { params.push(data[f]); sets.push(`${f} = $${params.length}`); }
  }
  const lookupIdx = {};            // domain / funder are added after the name is matched to the list
  if (!sets.length && !data.coordinator_ids && !data.partners && !hasLookupChange) {
    return res.status(400).json({ success: false, message: 'Nothing to update' });
  }
  for (const f of ['pro_domain', 'pro_funder']) {
    if (data[f] !== undefined) { params.push(null); lookupIdx[f] = params.length; sets.push(`${f} = $${params.length}`); }
  }
  sets.push('pro_updated_at = NOW()');
  params.push(id);
  let where = `pro_id = $${params.length} AND pro_is_archived = false`;
  if (!isAdmin) {                       // a PM can only touch their own project
    params.push(req.user.user_id);
    where += ` AND pro_managed_by = $${params.length}`;
  }

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    if (data.pro_managed_by && !(await validManager(client, data.pro_managed_by))) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'pro_managed_by must be an active user with the Project Manager role' });
    }
    if (data.coordinator_ids && !(await validCoordinators(client, data.coordinator_ids))) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Every coordinator must be an active user with the Coordinator role' });
    }

    if (lookupIdx.pro_domain) params[lookupIdx.pro_domain - 1] = (await resolveName(client, 'domains', data.pro_domain, req.user.user_id)).name;
    if (lookupIdx.pro_funder) params[lookupIdx.pro_funder - 1] = (await resolveName(client, 'funders', data.pro_funder, req.user.user_id)).name;

    const upd = await client.query(
      `UPDATE projects SET ${sets.join(', ')} WHERE ${where} RETURNING pro_id`,
      params
    );
    if (!upd.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Project not found' });
    }
    if (data.coordinator_ids) await setCoordinators(client, id, data.coordinator_ids);
    if (data.partners) await setPartners(client, id, data.partners, req.user.user_id);

    await audit(client, req.user.user_id, 'UPDATE', id, { changed: Object.keys(data) });
    await client.query('COMMIT');

    res.json({ success: true, project: await fetchOne(id, req.user) });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    handleError(res, error, 'Update Project');
  } finally {
    client.release();
  }
};

// Admin: any project. Project Manager: their own projects. "Delete" = archive, so tasks and reports
// keep their parent project. Only an Admin can see archived projects and restore them.
const archiveProject = async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, message: 'Invalid project id' });
  const ownerOnly = req.user.role === 'Project_Manager';

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      `UPDATE projects
          SET pro_is_archived = true, pro_archived_at = NOW(), pro_archived_by = $2, pro_updated_at = NOW()
        WHERE pro_id = $1 AND pro_is_archived = false${ownerOnly ? ' AND pro_managed_by = $2' : ''}
        RETURNING pro_id`,
      [id, req.user.user_id]
    );
    if (!r.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Project not found' });
    }
    await audit(client, req.user.user_id, 'ARCHIVE', id, {});
    await client.query('COMMIT');
    res.json({ success: true, message: 'Project archived' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    handleError(res, error, 'Archive Project');
  } finally {
    client.release();
  }
};

// Admin only: bring an archived project back
const restoreProject = async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, message: 'Invalid project id' });

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      `UPDATE projects
          SET pro_is_archived = false, pro_archived_at = NULL, pro_archived_by = NULL, pro_updated_at = NOW()
        WHERE pro_id = $1 AND pro_is_archived = true
        RETURNING pro_id`,
      [id]
    );
    if (!r.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Archived project not found' });
    }
    await audit(client, req.user.user_id, 'RESTORE', id, {});
    await client.query('COMMIT');
    res.json({ success: true, message: 'Project restored' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    handleError(res, error, 'Restore Project');
  } finally {
    client.release();
  }
};

module.exports = {
  listProjects, getProject, listArchived, listCoordinators, listManagers,
  createProject, updateProject, archiveProject, restoreProject
};
