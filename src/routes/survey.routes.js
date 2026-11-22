const express = require('express');
const {
  listSurveys,
  getSurvey,
  getTemplate,
  createSurvey,
  updateSurvey,
  setActive,
  deleteSurvey,
  getResults,
  getPostExamScale,
  updatePostExamScale,
  resetPostExamScale,
  getPreExamScale,
  updatePreExamScale,
  resetPreExamScale,
} = require('../controllers/survey.controller');
const { protect, adminOnly } = require('../middleware/auth');

const router = express.Router();

router.use(protect, adminOnly);

router.get('/', listSurveys);
router.get('/template', getTemplate);
// قبل '/:id' حتى لا يُقرأ 'post-exam-scale' أو 'pre-exam-scale' كمعرّف
router.get('/post-exam-scale', getPostExamScale);
router.put('/post-exam-scale', updatePostExamScale);
router.delete('/post-exam-scale', resetPostExamScale);
router.get('/pre-exam-scale', getPreExamScale);
router.put('/pre-exam-scale', updatePreExamScale);
router.delete('/pre-exam-scale', resetPreExamScale);
router.post('/', createSurvey);
router.get('/:id', getSurvey);
router.put('/:id', updateSurvey);
router.delete('/:id', deleteSurvey);
router.post('/:id/active', setActive);
router.get('/:id/results', getResults);

module.exports = router;