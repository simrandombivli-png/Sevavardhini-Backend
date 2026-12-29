const express = require('express');
const router = express.Router();
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');
const c = require('../controllers/leaveController');

router.use(authenticateToken);

// Must stay ABOVE '/:id'
router.get('/balances', c.getBalances);

router.get('/', c.listLeaves);
router.post('/', c.applyLeave);
router.patch('/:id/status', authorizeRoles('Admin', 'Project_Manager'), c.reviewLeave);
router.delete('/:id', c.cancelLeave);

module.exports = router;
