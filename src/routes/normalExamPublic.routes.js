const express = require('express');
const {
  getMeta,
  getQuestions,
  submit,
} = require('../controllers/normalExamPublic.controller');
const { protect, optionalAuth } = require('../middleware/auth');

const router = express.Router();

router.get('/:code', optionalAuth, getMeta);
router.get('/:code/questions', protect, getQuestions);
router.post('/:code/submit', protect, submit);

module.exports = router;