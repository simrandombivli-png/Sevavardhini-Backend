const express = require('express');
const router = express.Router();
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');
const c = require('../controllers/reportController');

router.use(authenticateToken);   // Coordinators are on no report below, so they get 403 on all of them

const adminOnly = authorizeRoles('Admin');
const adminOrPm = authorizeRoles('Admin', 'Project_Manager');   // a PM only ever sees their own projects

router.get('/project-summary', adminOrPm, c.projectSummary);
router.get('/task-status', adminOrPm, c.taskStatus);
router.get('/completed-projects', adminOrPm, c.completedProjects);
router.get('/priority', adminOrPm, c.priorityReport);

router.get('/by-domain', adminOnly, c.projectsByDomain);
router.get('/funders', adminOnly, c.funderReport);
router.get('/monthly-activity', adminOnly, c.monthlyActivity);

module.exports = router;