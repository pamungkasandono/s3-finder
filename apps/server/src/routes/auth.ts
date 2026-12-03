import { Router } from 'express';
import { login, logout, getAuthStatus, resetVault } from '../middleware/auth.js';

const router = Router();

router.post('/login', login);
router.post('/logout', logout);
router.get('/status', getAuthStatus);
router.post('/reset-vault', resetVault);

export default router;
