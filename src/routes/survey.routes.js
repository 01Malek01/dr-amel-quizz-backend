const express = require('express');
const {
  listSurveys,
  getSurvey,
  getTemplate,
  createSurvey,
  duplicateSurvey,
  updateSurvey,
  setActive,
  deleteSurvey,
  getResults,
  getPostExamScale,
  updatePostExamScale,
  resetPostExamScale,
} = require('../controllers/survey.controller');
const { protect, adminOnly } = require('../middleware/auth');

const router = express.Router();

router.use(protect, adminOnly);

router.get('/', listSurveys);
router.get('/template', getTemplate);
// قبل '/:id' حتى لا يُقرأ 'post-exam-scale' كمعرّف
router.get('/post-exam-scale', getPostExamScale);
router.put('/post-exam-scale', updatePostExamScale);
router.delete('/post-exam-scale', resetPostExamScale);
router.post('/', createSurvey);
router.get('/:id', getSurvey);
router.put('/:id', updateSurvey);
router.delete('/:id', deleteSurvey);
router.post('/:id/duplicate', duplicateSurvey);
router.post('/:id/active', setActive);
router.get('/:id/results', getResults);

module.exports = router;