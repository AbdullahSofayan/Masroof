-- Run once on an existing Masroof MySQL database before starting the updated API.
ALTER TABLE EXPENSE ADD COLUMN merchant_name VARCHAR(255) NULL;
