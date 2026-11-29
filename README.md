# Ke/De Nakkavita Kanishta Vidyalaya - Excel Marks Management System

Node.js + Express + MySQL. Teachers enter marks directly in Excel and upload the file.

## Setup
1. Install Node.js 18+ and MySQL 8.
2. `npm install`
3. Copy `.env.example` to `.env`; set DB_PASSWORD, SESSION_SECRET and TEMPLATE_SECRET (long random strings).
4. `npm run init-db`  (creates tables + sample data)
5. `npm start`  ->  http://localhost:3000
Sample logins: admin / Admin@123, teacher1 / Teacher@123 (change immediately).

## Separate links (same domain, 3 login pages)
- Students: `https://YOUR-DOMAIN/student`  (Student ID + PIN)
- Teachers: `https://YOUR-DOMAIN/teacher`
- Admin (you only): `https://YOUR-DOMAIN/admin`
A teacher cannot log in on the admin page and vice versa. If you already installed the earlier version, run `npm run init-db` again to create the new tables (existing data is kept).

## Student results rules
Admin -> Manage Data -> Students -> choose class -> "Generate login PINs (Excel)": print the sheet, give each student only their own PIN (PINs are stored hashed and cannot be viewed again; use "New PIN" per student if forgotten). A student sees only their own results, and only after every student in the class has an approved mark for every compulsory subject. Total/average/rank use compulsory subjects; absent (AB) is not zero and an absent student is not ranked; ties rank 1,2,2,4. Grades come from Manage Data -> Grading Scale (percentage based, default A75 B65 C50 S35 W0). 5 wrong PIN attempts lock the account for 15 minutes.

## Adding your school's data (Admin -> Manage Data)
Add in this order: Academic Years -> Terms -> Grades -> Subjects -> Classes -> Teachers -> Teacher Assignments -> Students (one by one, or bulk from Excel per class) -> Examinations (tick auto-configure, then fine-tune in Template Settings).
Removing a record that is already used (marks, classes, exams) is blocked; students and teachers are deactivated, not erased.

## Workflow
Login -> select year/grade/class/term/exam/subject -> Download Excel -> type marks in Excel (AB = absent)
-> Upload -> Preview (valid / invalid / missing / duplicate + error report) -> Confirm -> Admin approves.

## Security built in
- Teachers only see/use classes+subjects in `teacher_assignments`; re-checked on download, upload and confirm.
- Template carries a hidden HMAC-signed exam/class/subject ID; every Student ID, class, subject and max mark is re-verified against MySQL.
- .xlsx only, 5 MB limit, ZIP-signature check, macro-containing files rejected, files never executed, stored under random names.
- Approved marks are never overwritten by teachers; only Admin "Approve + overwrite".
- Confirm/approve run in MySQL transactions; every action is written to `audit_logs`; bcrypt passwords, rate-limited login, CSRF header + SameSite cookies, Helmet CSP.

## Production notes
Use HTTPS (set NODE_ENV=production) and a persistent session store (e.g. express-mysql-session). 
