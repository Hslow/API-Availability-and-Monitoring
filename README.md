# API Monitoring System

## 1. Install the tools

- Node.js 24 LTS (22.12 or newer also works)
- MySQL 8, through Docker Desktop or the MySQL Community Server installer

Run all commands below in Command Prompt, from the project folder.

## 2. Install the project

```
npm run install:all
```

## 3. Create the settings file

Create `backend\.env` with your own passwords:

```
PORT=3000

DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=monitor_user
DB_PASSWORD=your_password
DB_NAME=monitoring
DB_ROOT_PASSWORD=your_root_password
```

## 4. Start the database

**Option A: Docker**

```
npm run db:up
```

**Option B: MySQL installed on your computer**

Run as root in the MySQL command line, using the same password as `DB_PASSWORD`:

```sql
CREATE DATABASE monitoring;
CREATE USER 'monitor_user'@'localhost' IDENTIFIED BY 'your_password';
CREATE USER 'monitor_user'@'127.0.0.1' IDENTIFIED BY 'your_password';
GRANT ALL ON monitoring.* TO 'monitor_user'@'localhost';
GRANT ALL ON monitoring.* TO 'monitor_user'@'127.0.0.1';
```

Then create the tables in Command Prompt:

```
mysql -u root -p monitoring < backend\db\init.sql
```

## 5. Run the system

```
npm run doctor
npm start
```

Open http://127.0.0.1:3000. Press **Ctrl+C** to stop.

If you used Docker, stop the database with `npm run db:down`.
