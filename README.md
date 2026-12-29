# Sevavardhini Backend

REST API for the Sevavardhini NGO project-management web app. It handles login and user accounts, projects, tasks and remarks, progress tracking, leave management, a dashboard, and reports (JSON or CSV).

- **Runtime:** Node.js (CommonJS), Express 5
- **Database:** PostgreSQL (hosted on Supabase), accessed directly with `pg`
- **Auth:** JWT (HS256) sent as a Bearer token; passwords hashed with bcrypt
- **Security middleware:** Helmet, CORS allow-list, rate limiting on login, 10 KB request body limit

## Quick start (local)

Requires Node.js 18 or newer and a PostgreSQL database (see [Database setup](#database-setup)).

```bash
git clone https://github.com/simrandombivli-png/Sevavardhini-Backend.git
cd Sevavardhini-Backend
npm install
cp .env.example .env        # on Windows PowerShell: copy .env.example .env
# edit .env with your own values (see the table below)
npm run dev                 # auto-restarts on changes; use "npm start" in production
```

Check that it works: open `http://localhost:5000/health`. It should return `{"status":"ok"}`. If it returns `{"status":"unavailable"}`, the database connection is not working.

## Environment variables

Set these in `.env` locally, and in your hosting dashboard (for example Render) in production. **Never commit `.env`.**

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string. With Supabase, use the **Session pooler** string from Project → Connect. URL-encode special characters in the password. |
| `JWT_SECRET` | Yes | Secret used to sign tokens. The server refuses to start if it is missing or shorter than 32 characters. Use a long random value. |
| `FRONTEND_URL` | Yes | Allowed website address(es) for CORS. Use the exact frontend URL, for example `https://your-app.vercel.app`. Separate several with commas. Use `*` only for local testing. |
| `PORT` | No | Port to listen on. Default `5000`. |
| `JWT_EXPIRES_IN` | No | Token lifetime. Default `8h`. |
| `APP_URL` | No | Address of the website. If set, invite responses include a ready-to-send `invite_link`. |
| `NODE_ENV` | Production: yes | Set to `production`. This tightens the login rate limit from 100 to 10 attempts per 15 minutes per IP. |

## Database setup

1. Create a Supabase project and copy its **Session pooler** connection string into `DATABASE_URL`.
2. In the Supabase **SQL Editor**, run `supabase/schema_runnable.sql`. It creates all the tables and adds the required lookup rows (domain `General`, funder `NA`, delay reason `Other`). It is safe to run again, and it adds the leave table and user columns to an older database. `supabase/schema_structure.sql` is a reference export and is not meant to be run.
3. Add your organisation's own delay reasons to `delay_reasons` if you need more than `Other` (which requires a written note).

4. Create the first Admin (there is no sign-up page; later users are added by an Admin):

   ```bash
   node -e "console.log(require('bcryptjs').hashSync('ChooseAPassword1',10))"
   ```

   Passwords must be 8 to 16 characters. Paste the output (it starts with `$2a$10$`) into:

   ```sql
   INSERT INTO users (user_name, email, password, role)
   VALUES ('Admin Name', 'admin@example.org', '<PASTE_HASH_HERE>', 'Admin');
   ```

   Log in, then change this password straight away with `PATCH /api/auth/change-password`.

## Roles

| Role | Can do |
| --- | --- |
| `Admin` | Everything: manage users, see all projects and tasks, edit any project, view archived projects, reports, review leave. |
| `Project_Manager` | See and manage their own projects and those projects' tasks; reports for their projects; review leave requests from all users. |
| `Coordinator` | See projects they are assigned to; update the status of their own tasks and add remarks; apply for leave. No reports. |

## API overview

Base path `/api`. Except for the public routes, send `Authorization: Bearer <token>`. Every response has the shape `{ "success": true|false, ... }`; failures include a `message`.
Common status codes: `400` invalid input, `401` missing/invalid token or login, `403` wrong role, `404` not found (also used when you may not see a record), `409` conflict, `429` too many attempts.

### Auth
| Method and path | Access | Purpose |
| --- | --- | --- |
| `POST /auth/login` | Public (rate-limited) | Log in with `email` and `password`; returns `token` and `user`. |
| `GET /auth/me` | Any user | Current user's profile. |
| `PATCH` or `PUT /auth/change-password` | Any user | Body `current_password`, `new_password` (8 to 16 characters). |
| `GET /auth/invite/:token` | Public (rate-limited) | Shows who an invite link is for. |
| `POST /auth/set-password` | Public (rate-limited) | Body `token`, `password`. Sets the first password; each link works once. |

### Users (Admin only)
| Method and path | Purpose |
| --- | --- |
| `GET /users?role=&status=&q=` | List users. |
| `POST /users` | Create a user (`user_name`, `email`, `role`). Returns a one-time invite link valid for 48 hours. |
| `POST /users/:id/invite` | Issue a new link (lost link, or forgotten password). |
| `PATCH /users/:id` | Change `user_name`, `role` or `user_is_active`. Deactivating a user is the way to "delete" them. |

### Projects
| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /projects` | Any (scoped by role) | List; filters `status`, `q`, `domain`, `funder`, `location`, `partner`. Ongoing projects come first, Completed last. |
| `GET /projects/:id` | Any (scoped) | One project. |
| `POST /projects` | Admin, PM | Create. |
| `PATCH` or `PUT /projects/:id` | Admin, PM (own projects) | Update. |
| `DELETE /projects/:id` | Admin, PM (own projects) | Archive (not a real delete). |
| `GET /projects/archived`, `POST /projects/:id/restore` | Admin | View and restore archived projects. |
| `GET /projects/coordinators`, `GET /projects/managers` | Admin, PM / Admin | Lists for the assignment dropdowns. |

### Tasks
| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /tasks` | Any (scoped) | List; filters `project_id`, `status`, `priority`, `assigned_to`, `q`. |
| `GET /tasks/:id` | Any (scoped) | One task. |
| `POST /tasks`, `PATCH /tasks/:id`, `DELETE /tasks/:id` | Admin, PM | Create, edit, delete tasks of their projects. |
| `PATCH /tasks/:id/status` | Any (coordinators: own tasks only) | Change status. A coordinator must give a reason for an overdue, unfinished task. |
| `GET /tasks/:id/remarks`, `POST /tasks/:id/remarks` | Anyone who can see the task / Coordinator | Read and add remarks. |
| `GET /tasks/project/:projectId/coordinators` | Admin, PM | Coordinators who can be assigned. |

### Progress, dashboard, lookups
| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /progress`, `GET /progress/delayed`, `GET /progress/:id` | Any (scoped) | Completion percentage and delayed tasks. |
| `GET /dashboard` | Any (scoped) | Summary counts. |
| `GET /lookups` | Any | Dropdown values: domains, funders, partners, delay reasons. |
| `POST /lookups/:type` | Admin, PM | Add a value; `type` is `domains`, `funders` or `partners`. |

### Leave
| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /leaves?status=` | Any | Admin and PM see all requests; a Coordinator sees their own. `status`: `Pending`, `Approved`, `Rejected`. |
| `GET /leaves/balances` | Any | Your own leave balances. |
| `POST /leaves` | Any | Apply. Body: `leave_type`, `from_date`, `to_date`, `reason`; optional `is_half_day`, `half_day_session` (`First Half` or `Second Half`), `is_pre_sanctioned` (default `true`), `has_medical_cert`, `child_birth_date`. |
| `PATCH /leaves/:id/status` | Admin, PM | Body `status`: `Approved` or `Rejected`. Only pending requests. |
| `DELETE /leaves/:id` | Owner or Admin | Cancel a pending request. |

Leave types: `Casual Leave`, `Sick Leave`, `Earned Leave`, `Short Leave`, `Maternity Leave`, `Paternity Leave`, `Unpaid Leave`.

The rules are in `utils/leavePolicy.js`. Annual quotas are 7 casual, 15 sick and 15 earned days (pro-rated in the joining year). Probation lasts 6 months. Short leave is limited to 2 a month, maternity leave is 26 weeks and paternity leave 5 days.

Balances depend on `joined_date`, `gender`, `employment_type` and `contract_working_days` in the `users` table. The API cannot set these yet, so edit them in the database. The public holiday list is hard-coded for 2026 and needs updating each year.

### Reports (Admin, Project Manager)
`GET /reports/` followed by `project-summary`, `completed-projects`, `task-status`, `priority`, `by-domain`, `funders`, `partners`, `delay-reasons` or `monthly-activity`. Add `?format=csv` to download a CSV file. Most reports accept `status`, `priority`, `from` and `to` (`YYYY-MM-DD`) filters.

## Project structure

```
server.js            App setup and route mounting
config/db.js         PostgreSQL connection pool
middleware/          authenticateToken, authorizeRoles
routes/              URL to controller mapping, with role rules
controllers/         Request handling and validation
utils/               Role scope, invites, lookups, delayed-task and leave-policy helpers
supabase/            Database schema files
```

## Security notes

- Queries are parameterised; dynamic parts come from fixed lists, not from user input.
- Registration links are random, stored only as a hash, expire after 48 hours and work once.
- A deactivated user is blocked on their next request, even with a valid token.
- Keep `.env` out of git. If a secret is ever exposed, change it and redeploy: rotate `JWT_SECRET` (this logs everyone out) and reset the database password.
- Run `npm audit` regularly and apply fixes.

## Hosting notes

- Set every variable from the table above in the hosting dashboard, including `NODE_ENV=production`.
- Free hosting tiers can pause or sleep after a period of inactivity (Supabase pauses idle free projects, and free web services can sleep). For a live system, check the current plan terms and consider a paid plan or a keep-alive.
- Check what backups your database plan includes before relying on it for real data.

## Ownership and licence

Belongs to Team Niriksak, FCRIT,Vashi and Sevavardhini NGO.
