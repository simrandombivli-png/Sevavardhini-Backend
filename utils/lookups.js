// Dropdown lists (domains, CSR companies, partner organisations).
// Anyone who can create or edit a project may add a new option; a name that already exists
// (in any capitals or spacing) is reused, never duplicated.
// Table and column names below are a fixed list, never taken from user input.
const LOOKUPS = {
  domains:  { table: 'domains', id: 'domain_id', name: 'domain_name', active: 'domain_is_active', by: null, max: 100 },
  funders:  { table: 'funders', id: 'funder_id', name: 'funder_name', active: 'funder_is_active', by: 'funder_created_by', max: 150 },
  partners: { table: 'partner_organizations', id: 'partner_id', name: 'partner_name', active: null, by: 'partner_created_by', max: 150 },
};

// "NA", "N/A" and "n.a." all mean "none"
const isNone = (v) => /^n\.?\/?a\.?$/i.test(String(v).trim());

const cleanName = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

// Finds the option by name (ignoring capitals and spacing) or creates it. Returns { id, name, created }.
const resolveName = async (client, type, rawName, userId) => {
  const L = LOOKUPS[type];
  const name = cleanName(rawName);
  if (!name || name.length > L.max) throw Object.assign(new Error('bad name'), { code: 'BAD_LOOKUP_NAME' });

  const find = () => client.query(
    `SELECT ${L.id} AS id, ${L.name} AS name FROM ${L.table} WHERE lower(btrim(${L.name})) = lower($1)`, [name]);

  let r = await find();
  if (r.rowCount) {
    if (L.active) await client.query(`UPDATE ${L.table} SET ${L.active} = true WHERE ${L.id} = $1 AND ${L.active} = false`, [r.rows[0].id]);
    return { ...r.rows[0], created: false };
  }
  const cols = L.by ? `${L.name}, ${L.by}` : L.name;
  const vals = L.by ? '$1, $2' : '$1';
  const ins = await client.query(
    `INSERT INTO ${L.table} (${cols}) VALUES (${vals}) ON CONFLICT DO NOTHING RETURNING ${L.id} AS id, ${L.name} AS name`,
    L.by ? [name, userId] : [name]);
  if (ins.rowCount) return { ...ins.rows[0], created: true };
  r = await find();                       // someone added the same name a moment ago
  return { ...r.rows[0], created: false };
};

module.exports = { LOOKUPS, isNone, cleanName, resolveName };
