// Every test run gets a fixed encryption key, so tests never create backend/.settings-key.
process.env.SETTINGS_ENCRYPTION_KEY = process.env.SETTINGS_ENCRYPTION_KEY || 'f'.repeat(64);
