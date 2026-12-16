const express = require('express');
const router = express.Router();
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');
const c = require('../controllers/lookupController');

router.use(authenticateToken);
router.get('/', c.getLookups);                                              // every role (the remark form needs delay_reasons)
router.post('/:type', authorizeRoles('Admin', 'Project_Manager'), c.addLookup);   // type = domains | funders | partners

module.exports = router;
