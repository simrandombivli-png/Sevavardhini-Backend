const db = require('../config/db');
const { LOOKUPS, isNone, resolveName } = require('../utils/lookups');

// One call fills every dropdown on the project forms and the task remark form.
const getLookups = async (req, res) => {
  try {
    const [d, f, p, r] = await Promise.all([
      db.query('SELECT domain_name AS name FROM domains WHERE domain_is_active = true ORDER BY domain_name'),
      db.query(`SELECT funder_name AS name FROM funders WHERE funder_is_active = true AND funder_name <> 'NA'
                 ORDER BY funder_name`),
      db.query('SELECT partner_id, partner_name AS name FROM partner_organizations ORDER BY partner_name'),
      db.query('SELECT reason_name AS name FROM delay_reasons WHERE reason_is_active = true ORDER BY reason_id'),
    ]);
    res.json({
      success: true,
      domains: d.rows.map((x) => x.name),
      // "NA" is always the first choice. The frontend can show it as "N/A".
      funders: ['NA', ...f.rows.map((x) => x.name)],
      // "N/A" for partners means none selected: send an empty list.
      partners: p.rows.map((x) => ({ partner_id: x.partner_id, partner_name: x.name })),
      delay_reasons: r.rows.map((x) => x.name),
    });
  } catch (error) {
    console.error('Get Lookups Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

// Add a new option from the form ("Add new" in a dropdown). Admin and Project Manager.
const addLookup = async (req, res) => {
  const type = req.params.type;
  if (!LOOKUPS[type]) return res.status(404).json({ success: false, message: 'Unknown list' });
  const name = req.body && req.body.name;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > LOOKUPS[type].max) {
    return res.status(400).json({ success: false, message: `name is required (max ${LOOKUPS[type].max} characters)` });
  }
  if (isNone(name)) return res.status(400).json({ success: false, message: '"NA" is already available as the "no value" choice' });

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const item = await resolveName(client, type, name, req.user.user_id);
    if (item.created) {
      await client.query(
        `INSERT INTO audit_logs (log_user_id, log_action, log_entity_type, log_entity_id, log_details)
         VALUES ($1, 'CREATE', $2, $3, $4)`,
        [req.user.user_id, `lookup_${type}`, item.id, JSON.stringify({ name: item.name })]);
    }
    await client.query('COMMIT');
    res.status(item.created ? 201 : 200).json({ success: true, created: item.created, item: { id: item.id, name: item.name } });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Add Lookup Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  } finally {
    client.release();
  }
};

module.exports = { getLookups, addLookup };
