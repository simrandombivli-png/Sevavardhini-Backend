const express = require('express');
const router = express.Router();
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');
const c = require('../controllers/taskController');

router.use(authenticateToken);

// Must stay ABOVE '/:id'.
router.get('/project/:projectId/coordinators', authorizeRoles('Admin', 'Project_Manager'), c.listAssignees);

router.get('/', c.listTasks);                 // each role sees only its own scope
router.get('/:id', c.getTask);
router.get('/:id/photo', c.getPhoto);
router.post('/:id/photo', authorizeRoles('Coordinator'), express.json({ limit: '3mb' }), c.savePhoto);
router.post('/', authorizeRoles('Admin', 'Project_Manager'), c.createTask);
router.get('/:id/remarks', c.listRemarks);                                  // anyone who can see the task
router.post('/:id/remarks', authorizeRoles('Coordinator'), c.addRemark);    // only the assigned coordinator
router.patch('/:id', authorizeRoles('Admin', 'Project_Manager'), c.updateTask);
router.patch('/:id/status', c.updateStatus);  // for coordinators, the controller checks the task is theirs
router.delete('/:id', authorizeRoles('Admin', 'Project_Manager'), c.deleteTask);

module.exports = router;
