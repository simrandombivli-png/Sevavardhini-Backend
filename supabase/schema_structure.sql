-- WARNING: This schema is for context only and is not meant to be run.
-- Table order and constraints may not be valid for execution.

CREATE TABLE public.users (
  user_id integer NOT NULL DEFAULT nextval('users_user_id_seq'::regclass),
  user_name character varying NOT NULL,
  email character varying NOT NULL UNIQUE,
  password character varying,
  role character varying NOT NULL CHECK (role::text = ANY (ARRAY['Admin'::character varying, 'Project_Manager'::character varying, 'Coordinator'::character varying]::text[])),
  user_created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
  user_updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
  user_is_active boolean NOT NULL DEFAULT true,
  user_created_by integer,
  joined_date date DEFAULT CURRENT_DATE,
  gender character varying CHECK (gender::text = ANY (ARRAY['male'::character varying, 'female'::character varying, 'other'::character varying]::text[])),
  employment_type character varying NOT NULL DEFAULT 'permanent'::character varying CHECK (employment_type::text = ANY (ARRAY['permanent'::character varying, 'probation'::character varying, 'contract'::character varying]::text[])),
  contract_working_days integer DEFAULT 0,
  CONSTRAINT users_pkey PRIMARY KEY (user_id),
  CONSTRAINT users_user_created_by_fkey FOREIGN KEY (user_created_by) REFERENCES public.users(user_id)
);
CREATE TABLE public.projects (
  pro_id integer NOT NULL DEFAULT nextval('projects_pro_id_seq'::regclass),
  pro_title character varying NOT NULL,
  pro_description text,
  pro_domain character varying NOT NULL DEFAULT 'General'::character varying,
  pro_status character varying DEFAULT 'Planning'::character varying CHECK (pro_status::text = ANY (ARRAY['Planning'::character varying, 'Ongoing'::character varying, 'Completed'::character varying]::text[])),
  start_date date,
  end_date date,
  pro_managed_by integer,
  pro_created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
  pro_updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
  pro_is_archived boolean NOT NULL DEFAULT false,
  pro_archived_at timestamp with time zone,
  pro_archived_by integer,
  pro_funder character varying NOT NULL DEFAULT 'NA'::character varying,
  pro_location character varying NOT NULL CHECK (char_length(btrim(pro_location::text)) >= 1),
  pro_details text CHECK (pro_details IS NULL OR char_length(pro_details) <= 2000),
  CONSTRAINT projects_pkey PRIMARY KEY (pro_id),
  CONSTRAINT projects_pro_domain_fkey FOREIGN KEY (pro_domain) REFERENCES public.domains(domain_name),
  CONSTRAINT projects_pro_managed_by_fkey FOREIGN KEY (pro_managed_by) REFERENCES public.users(user_id),
  CONSTRAINT projects_pro_archived_by_fkey FOREIGN KEY (pro_archived_by) REFERENCES public.users(user_id),
  CONSTRAINT projects_pro_funder_fkey FOREIGN KEY (pro_funder) REFERENCES public.funders(funder_name)
);
CREATE TABLE public.tasks (
  task_id integer NOT NULL DEFAULT nextval('tasks_task_id_seq'::regclass),
  project_id integer NOT NULL,
  task_title character varying NOT NULL,
  task_description text,
  task_assigned_to integer,
  task_status character varying DEFAULT 'Pending'::character varying CHECK (task_status::text = ANY (ARRAY['Pending'::character varying, 'In_Progress'::character varying, 'Completed'::character varying]::text[])),
  task_priority character varying DEFAULT 'Medium'::character varying CHECK (task_priority::text = ANY (ARRAY['Low'::character varying, 'Medium'::character varying, 'High'::character varying]::text[])),
  deadline date,
  task_created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
  task_updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT tasks_pkey PRIMARY KEY (task_id),
  CONSTRAINT tasks_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(pro_id),
  CONSTRAINT tasks_task_assigned_to_fkey FOREIGN KEY (task_assigned_to) REFERENCES public.users(user_id)
);
CREATE TABLE public.user_invites (
  invite_id integer NOT NULL DEFAULT nextval('user_invites_invite_id_seq'::regclass),
  invite_user_id integer NOT NULL,
  invite_token_hash character varying NOT NULL UNIQUE,
  invite_expires_at timestamp with time zone NOT NULL,
  invite_used_at timestamp with time zone,
  invite_created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT user_invites_pkey PRIMARY KEY (invite_id),
  CONSTRAINT user_invites_invite_user_id_fkey FOREIGN KEY (invite_user_id) REFERENCES public.users(user_id)
);
CREATE TABLE public.project_coordinators (
  coord_project_id integer NOT NULL,
  coord_user_id integer NOT NULL,
  coord_assigned_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT project_coordinators_pkey PRIMARY KEY (coord_project_id, coord_user_id),
  CONSTRAINT project_coordinators_coord_user_id_fkey FOREIGN KEY (coord_user_id) REFERENCES public.users(user_id),
  CONSTRAINT project_coordinators_coord_project_id_fkey FOREIGN KEY (coord_project_id) REFERENCES public.projects(pro_id)
);
CREATE TABLE public.audit_logs (
  log_id integer NOT NULL DEFAULT nextval('audit_logs_log_id_seq'::regclass),
  log_user_id integer,
  log_action character varying NOT NULL,
  log_entity_type character varying NOT NULL,
  log_entity_id integer,
  log_details jsonb,
  log_created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT audit_logs_pkey PRIMARY KEY (log_id),
  CONSTRAINT audit_logs_log_user_id_fkey FOREIGN KEY (log_user_id) REFERENCES public.users(user_id)
);
CREATE TABLE public.task_remarks (
  remark_id integer NOT NULL DEFAULT nextval('task_remarks_remark_id_seq'::regclass),
  remark_task_id integer NOT NULL,
  remark_user_id integer NOT NULL,
  remark_text text NOT NULL CHECK (char_length(remark_text) >= 1 AND char_length(remark_text) <= 500),
  remark_created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  remark_reason character varying,
  CONSTRAINT task_remarks_pkey PRIMARY KEY (remark_id),
  CONSTRAINT task_remarks_remark_user_id_fkey FOREIGN KEY (remark_user_id) REFERENCES public.users(user_id),
  CONSTRAINT task_remarks_remark_reason_fkey FOREIGN KEY (remark_reason) REFERENCES public.delay_reasons(reason_name),
  CONSTRAINT task_remarks_remark_task_id_fkey FOREIGN KEY (remark_task_id) REFERENCES public.tasks(task_id)
);
CREATE TABLE public.domains (
  domain_id integer GENERATED ALWAYS AS IDENTITY NOT NULL,
  domain_name character varying NOT NULL UNIQUE,
  domain_is_active boolean NOT NULL DEFAULT true,
  domain_created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT domains_pkey PRIMARY KEY (domain_id)
);
CREATE TABLE public.funders (
  funder_id integer GENERATED ALWAYS AS IDENTITY NOT NULL,
  funder_name character varying NOT NULL UNIQUE CHECK (char_length(btrim(funder_name::text)) >= 1 AND char_length(btrim(funder_name::text)) <= 150),
  funder_is_active boolean NOT NULL DEFAULT true,
  funder_created_by integer,
  funder_created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT funders_pkey PRIMARY KEY (funder_id),
  CONSTRAINT funders_funder_created_by_fkey FOREIGN KEY (funder_created_by) REFERENCES public.users(user_id)
);
CREATE TABLE public.partner_organizations (
  partner_id integer GENERATED ALWAYS AS IDENTITY NOT NULL,
  partner_name character varying NOT NULL CHECK (char_length(btrim(partner_name::text)) >= 1 AND char_length(btrim(partner_name::text)) <= 150),
  partner_created_by integer,
  partner_created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT partner_organizations_pkey PRIMARY KEY (partner_id),
  CONSTRAINT partner_organizations_partner_created_by_fkey FOREIGN KEY (partner_created_by) REFERENCES public.users(user_id)
);
CREATE TABLE public.project_partners (
  pp_project_id integer NOT NULL,
  pp_partner_id integer NOT NULL,
  pp_assigned_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT project_partners_pkey PRIMARY KEY (pp_project_id, pp_partner_id),
  CONSTRAINT project_partners_pp_project_id_fkey FOREIGN KEY (pp_project_id) REFERENCES public.projects(pro_id),
  CONSTRAINT project_partners_pp_partner_id_fkey FOREIGN KEY (pp_partner_id) REFERENCES public.partner_organizations(partner_id)
);
CREATE TABLE public.delay_reasons (
  reason_id integer GENERATED ALWAYS AS IDENTITY NOT NULL,
  reason_name character varying NOT NULL UNIQUE,
  reason_is_active boolean NOT NULL DEFAULT true,
  reason_created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT delay_reasons_pkey PRIMARY KEY (reason_id)
);
CREATE TABLE public.leave_requests (
  leave_id integer GENERATED ALWAYS AS IDENTITY NOT NULL,
  user_id integer NOT NULL,
  leave_type character varying NOT NULL CHECK (leave_type::text = ANY (ARRAY['Casual Leave'::character varying, 'Sick Leave'::character varying, 'Earned Leave'::character varying, 'Short Leave'::character varying, 'Maternity Leave'::character varying, 'Paternity Leave'::character varying, 'Unpaid Leave'::character varying]::text[])),
  from_date date NOT NULL,
  to_date date NOT NULL,
  duration numeric NOT NULL CHECK (duration > 0::numeric),
  is_half_day boolean NOT NULL DEFAULT false,
  half_day_session character varying CHECK (half_day_session IS NULL OR (half_day_session::text = ANY (ARRAY['First Half'::character varying, 'Second Half'::character varying]::text[]))),
  is_pre_sanctioned boolean NOT NULL DEFAULT true,
  has_medical_cert boolean NOT NULL DEFAULT false,
  child_birth_date date,
  reason text NOT NULL CHECK (char_length(reason) >= 1 AND char_length(reason) <= 1000),
  status character varying NOT NULL DEFAULT 'Pending'::character varying CHECK (status::text = ANY (ARRAY['Pending'::character varying, 'Approved'::character varying, 'Rejected'::character varying]::text[])),
  reviewed_by integer,
  reviewed_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT leave_requests_pkey PRIMARY KEY (leave_id),
  CONSTRAINT leave_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id),
  CONSTRAINT leave_requests_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES public.users(user_id)
);
CREATE TABLE public.task_photos (
  photo_task_id integer NOT NULL,
  photo_user_id integer NOT NULL,
  photo_data bytea NOT NULL,
  latitude double precision CHECK (latitude >= '-90'::integer::double precision AND latitude <= 90::double precision),
  longitude double precision CHECK (longitude >= '-180'::integer::double precision AND longitude <= 180::double precision),
  captured_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT task_photos_pkey PRIMARY KEY (photo_task_id),
  CONSTRAINT task_photos_photo_task_id_fkey FOREIGN KEY (photo_task_id) REFERENCES public.tasks(task_id),
  CONSTRAINT task_photos_photo_user_id_fkey FOREIGN KEY (photo_user_id) REFERENCES public.users(user_id)
);