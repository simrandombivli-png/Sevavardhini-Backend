const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/authMiddleware');
const c = require('../controllers/progressController');
router.use(authenticateToken);
router.get('/', c.listProgress); // each role sees only its own projects
router.get('/:id', c.getProgress);
module.exports = router;
