const express = require('express');
const router = express.Router();
const { createInquiry, getInquiries, updateInquiryStatus, requestInquiryAccess, unlockInquiry, replyToInquiry } = require('../controllers/inquiryController');
const { protect } = require('../utils/authMiddleware');
const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage() });

router.post('/', createInquiry);
router.get('/', protect, getInquiries);
router.put('/:id', protect, updateInquiryStatus);
router.post('/:id/request', protect, requestInquiryAccess);
router.post('/:id/unlock', protect, unlockInquiry);
router.post('/:id/reply', protect, upload.array('attachments'), replyToInquiry);

module.exports = router;
