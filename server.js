require('dotenv').config();
for (const k of ['DATABASE_URL', 'JWT_SECRET', 'FRONTEND_URL']) {
  if (!process.env[k]) { console.error(`Missing ${k}`); process.exit(1); }
}
if (process.env.JWT_SECRET.length < 32) { console.error('JWT_SECRET too short'); process.exit(1); }
const helmet = require('helmet');
const express = require('express');
const cors = require('cors');
const db = require('./config/db');
const authRoutes = require('./routes/authRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');   
const projectRoutes = require('./routes/projectRoutes');
const taskRoutes = require('./routes/taskRoutes');
const progressRoutes = require('./routes/progressRoutes');
const reportRoutes = require('./routes/reportRoutes');
const lookupRoutes = require('./routes/lookupRoutes');
const userRoutes = require('./routes/userRoutes');
const leaveRoutes = require('./routes/leaveRoutes');

const app = express();
const allowedOrigins = process.env.FRONTEND_URL.split(',').map((s) => s.trim());

app.set('trust proxy', 1);
// Middlewares
app.use(helmet());
app.use(cors({ origin: allowedOrigins.includes('*') ? true : allowedOrigins }));
// Photo uploads are larger: their parser is in taskRoutes, after the login check
const smallJson = express.json({ limit: '10kb' });
app.use((req, res, next) =>
  /^\/api\/tasks\/\d+\/photo\/?$/i.test(req.path) ? next() : smallJson(req, res, next));

// Mount Authentication Routes
app.use('/api/auth', authRoutes);
app.use('/api/dashboard', dashboardRoutes); 
app.use('/api/projects', projectRoutes);                  
app.get('/health', async (req, res) => {
  try { await db.query('SELECT 1'); res.json({ status: 'ok' }); }
  catch { res.status(503).json({ status: 'unavailable' }); }
});
app.use('/api/tasks', taskRoutes);
app.use('/api/progress', progressRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/lookups', lookupRoutes);
app.use('/api/users', userRoutes);
app.use('/api/leaves', leaveRoutes);


// Start Server
const PORT = process.env.PORT || 5000;
app.use((req, res) => res.status(404).json({ success: false, message: 'Route not found' }));
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ success: false, message: 'Invalid JSON' });
  if (err.type === 'entity.too.large') return res.status(413).json({ success: false, message: 'Upload is too large' });
  console.error(err);
  res.status(500).json({ success: false, message: 'Internal server error' });
});
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});