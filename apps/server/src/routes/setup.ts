import express from 'express';
import { isSetupMode, setAdminPassword, validatePasswordStrength } from '../middleware/auth.js';
import { preferences } from '../services/db.js';

const router = express.Router();

// Check setup status
router.get('/status', (req, res) => {
    const autoSessionSecret = Boolean(
        process.env.DESKTOP_MODE === 'true' ||
        process.env.SESSION_SECRET ||
        preferences.get('session_secret')
    );
    res.json({
        configured: !isSetupMode(),
        autoSessionSecret,
    });
});

// Perform setup (set password)
router.post('/', async (req, res) => {
    if (process.env.DISABLE_SETUP_WIZARD === 'true') {
        return res.status(403).json({ error: 'Setup wizard is disabled.' });
    }

    // Setup is deliberately one-shot: once a password exists (via env var or this
    // wizard), this endpoint returns 403 forever. Otherwise any unauthenticated
    // request could reset the admin password.
    if (!isSetupMode()) {
        return res.status(403).json({ error: 'Server is already configured via setup wizard or environment variable.' });
    }

    const { password, sessionSecret } = req.body;

    if (!password || typeof password !== 'string') {
        return res.status(400).json({ error: 'Password is required' });
    }

    // 2. Validate password strength
    const check = validatePasswordStrength(password);
    if (!check.valid) {
        return res.status(400).json({ error: check.reason });
    }

    // 3. Validate session secret on server side
    const hasProvidedSecret = sessionSecret !== undefined && sessionSecret !== null && sessionSecret !== '';
    if (hasProvidedSecret && (typeof sessionSecret !== 'string' || sessionSecret.trim().length < 32)) {
        return res.status(400).json({ error: 'Session secret must be at least 32 characters' });
    }
    const hasConfiguredSecret = Boolean(
        process.env.SESSION_SECRET ||
        preferences.get('session_secret') ||
        process.env.DESKTOP_MODE === 'true'
    );
    if (!hasConfiguredSecret && !hasProvidedSecret) {
        return res.status(400).json({ error: 'Session secret must be at least 32 characters' });
    }

    try {
        // 4. Set password and session secret
        await setAdminPassword(password);

        if (hasProvidedSecret) {
            preferences.set('session_secret', sessionSecret.trim());
            console.log('Setup: Session secret configured');
        }

        res.json({ success: true, message: 'Setup completed successfully' });
    } catch (err: any) {
        console.error('Setup error:', err);
        res.status(500).json({ error: 'Internal setup error' });
    }
});

export default router;
