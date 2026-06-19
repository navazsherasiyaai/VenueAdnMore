const express = require('express');
const multer = require('multer');
const {
    createProposal,
    deleteProposal,
    exportProposalPdf,
    getProposalById,
    getProposals,
    getProposalTemplates,
    updateProposal
} = require('../controllers/proposalController');
const { protect } = require('../utils/authMiddleware');

const router = express.Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: Number(process.env.PROPOSAL_UPLOAD_FILE_SIZE || 20 * 1024 * 1024),
        files: Number(process.env.PROPOSAL_UPLOAD_FILE_COUNT || 10)
    }
});

const uploadFields = upload.fields([
    { name: 'detailFiles', maxCount: 8 },
    { name: 'templateFile', maxCount: 1 }
]);

router.use(protect);

router.get('/templates', getProposalTemplates);
router.route('/')
    .get(getProposals)
    .post(uploadFields, createProposal);

router.get('/:id/export/pdf', exportProposalPdf);
router.route('/:id')
    .get(getProposalById)
    .put(updateProposal)
    .delete(deleteProposal);

module.exports = router;
