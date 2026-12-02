const express = require('express');
const router = express.Router();
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');
const c = require('../controllers/reportController');
router.use(authenticateToken, authorizeRoles('Admin', 'Project_Manager'));
router.get('/project-summary', c.projectSummary);
router.get('/task-status', c.taskStatus);
router.get('/completed-projects', c.completedProjects);
module.exports = router;
