const express = require('express');
const router = express.Router();
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');
const c = require('../controllers/userController');

// Admin only: add users, see them, send a new link, change role or deactivate
router.use(authenticateToken, authorizeRoles('Admin'));
router.get('/', c.listUsers);
router.post('/', c.createUser);
router.post('/:id/invite', c.inviteUser);
router.patch('/:id', c.updateUser);

module.exports = router;
