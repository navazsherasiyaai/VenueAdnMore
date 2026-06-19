const express = require('express');
const router  = express.Router();
const aiController = require('../controllers/aiController');

router.post('/chat',          aiController.chat);
router.post('/find-venues',   aiController.findVenues);
router.post('/quick-inquiry', aiController.quickInquiry);

module.exports = router;
