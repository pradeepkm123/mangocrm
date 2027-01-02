# MangoFlo Advanced HRMS & Employee Engagement: the owner's brief

The owner's text, kept for the builders (sample screens and product photos in the original are left out; every list and field is kept).
Read it together with `docs/HRMS_PLAN.md`, whose "access rule" section settles where this brief contradicts itself:
**the final instruction is that every administrative process is for HR and the Super Admin only**, and a regular employee has only four functions
(read news and announcements, see events and invitations, send feedback, send confidential complaints).

Extend MangoFlo's existing HR module into a complete HRMS that manages internal communication, employee grievances, confidential documents,
payroll settlements, resignation, exit procedures and company assets. Available only to internal company employees and authorised management.
External partners (vendors, distributors, dealers and end customers) are restricted from all of it.

## 1. Access
Company announcements, company events: Super Admin and HR manage; employees view. Feedback and complaints: Super Admin and HR receive; employees submit.
Employee documents, salary and payroll, resignation and exit, full and final settlement, company asset management: Super Admin and HR manage
(the first draft let employees see their own released items; superseded by the final instruction above). HR and Super Admin have exclusive
administrative access to confidential employee information.

## 2. Company news and announcements
2.1 A common internal news feed visible to all employee logins ("Company Updates"; a post shows its author department, time, category badge, title,
image, text). Post categories: company news, management announcements, new product information, employee achievements, company policies, festival
greetings, holiday announcements, training programmes, company events, emergency announcements, circulars and notices.
2.2 Create announcement (HR and Super Admin): post category, title, description, audience (all; vendor, distributor and dealer excluded),
priority (normal, important, urgent). Also: attach images, videos and PDF documents; publish immediately or schedule; pin important announcements;
set post expiry date; edit or archive posts; enable or disable employee comments; require employee acknowledgment for important notices;
track who has viewed or acknowledged.
2.3 Company events (create and manage internal events): event name, date and time, location, description, selected employees or departments,
invitation image, attendance confirmation, event reminders, attendance tracking, event photographs. Employees respond Attending, Not Attending or Pending.

## 3. Employee feedback and complaints (confidential, between employees, HR and Super Admin)
3.1 Employees can submit: general feedback, company improvement suggestions, workplace complaints, salary-related concerns, management concerns,
workplace harassment complaints, IT and infrastructure issues, leave and attendance issues, confidential grievances. Form: category, subject, description.
3.2 HR grievance inbox (HR and Super Admin): ticket id (unique complaint reference), employee (authorised identity information), category, priority
(low, medium, high, urgent), submitted date, assigned officer (responsible HR employee), status (current resolution status), response (HR or Super Admin reply).
3.3 Complaint tracking: employee submits; HR and Super Admin receive a notification; authorised officer reviews; investigation or clarification;
resolution provided; employee acknowledgment; complaint closed.
Confidentiality: other employees cannot view complaints; department managers do not automatically receive confidential complaints; employees can propose
reopening unresolved complaints; provide an alternative escalation route if a complaint concerns HR or the Super Admin; sensitive complaint categories
have additional access restrictions.

## 4. Employee document management
4.1 A centralised digital document vault for every employee: offer letter, appointment letter, non-disclosure agreement (NDA), employment agreement,
personal verification documents, salary revision letter, payslips, performance documents, resignation letter, relieving letter, experience certificate,
full and final settlement.
4.2 Document generation (HR and Super Admin) from approved templates: select employee; select document type; automatically retrieve employee information;
generate official PDF; add company letterhead; add authorised signature; apply document reference number; preview and approve; release to the concerned
employee; maintain document version history.
4.3 Access control: HR and Super Admin manage employee documents; other internal departments cannot access the vault; vendors, distributors and dealers have
no access; record every document access, download, modification and release; restrict sensitive file downloads using secure, time-limited authorisation.
4.4 Payslip management: HR generates and manages monthly payslips containing basic salary, house rent allowance, other allowances, incentives, overtime,
gross earnings, applicable statutory deductions, approved additional deductions, net salary, payment date.

## 5. Resignation management
5.1 Fields: employee id, resignation date, proposed last working date, reason for resignation, notice period, supporting documents, additional remarks.
Only HR, Super Admin and the concerned employee can access the request, except limited information shared with authorised clearance officers when necessary.
5.2 HR review (HR and Super Admin): review resignation; accept or acknowledge; review notice period; confirm last working date; record management
discussion; approve notice-period waiver where authorised; schedule exit interview; initiate handover and clearance workflow.
5.3 Tracking: resignation submitted; HR review; Super Admin approval; notice period confirmation; work handover; department clearance; asset return;
exit interview; full and final settlement; relieving letter and experience certificate; employee account deactivation.

## 6. Employee exit
6.1 Exit clearance checklist before exit completion (progress such as "3 of 10 completed, 30%"): work and project handover; customer handover; pending
expense claims; laptop returned; mobile phone returned; ID card returned; office keys and accessories returned; software and account access revoked;
financial clearance; exit interview completed. Each clearance has the responsible approver, completion date, notes and evidence.
6.2 Exit interview (HR and Super Admin only): reason for leaving; employee experience; management feedback; workplace concerns; suggestions for
improvement; rehire eligibility; confidential interview notes.

## 7. Full and final settlement (F&F)
7.1 Calculator (HR and Super Admin). Earnings: final earned salary, eligible leave encashment, pending incentives, expense reimbursement, other eligible
benefits; total earnings. Approved deductions: outstanding salary advance, eligible notice-period recovery, approved asset recovery, applicable statutory
deductions; total deductions. Net final settlement payable = earnings minus deductions.
7.2 Components. Earnings: final earned salary, eligible leave encashment, pending incentives, pending bonus, overtime, expense reimbursement, eligible gratuity
or other benefits. Deductions: applicable statutory deductions, outstanding salary advance, authorised loan recovery, eligible notice-period recovery,
approved asset-related recovery, other permitted deductions, authorised adjustments. Deductions and benefits must be validated against applicable employment
requirements, contracts and company policies. **MangoFlo must not automatically deduct the original purchase cost of an unreturned or damaged asset.**
7.3 Approval: generate draft settlement statement; verify attendance and salary; verify pending incentives and expense claims; verify eligible benefits and
deductions; obtain HR approval; obtain Super Admin approval; generate final settlement statement; record payment reference; release approved documents to
the employee; maintain complete financial audit history.

## 8. Company asset management
8.1 Dashboard: total assets, assigned, available, under repair, missing, retired.
8.2 Registration (HR and Super Admin): laptops, mobile phones, ID cards, computers, access cards, accessories (service tag or serial number), SIM cards,
company vehicles, tools and equipment, office furniture, software licences, office keys, testing equipment. Fields: asset id (AST-LAP-001), category, brand,
model, serial number, purchase date, purchase value, warranty expiry, location (Head Office), condition (Good), assigned employee, status (Assigned).
8.3 Assignment: select employee and an available asset; record assignment date and condition; upload photographs; generate asset handover document; obtain
employee acknowledgment; set expected return date where applicable.
8.4 Employee asset records: the employee's assigned assets with asset id, value and status (e.g. company laptop AST-LAP-001, company mobile AST-MOB-014,
employee ID card AST-ID-028).
8.5 Return: verify asset id and serial number; inspect current condition; compare with the original handover condition; record accessories returned; upload
inspection photographs; record missing or damaged items; obtain employee acknowledgment; approve the return. Returned assets move to available inventory,
repair, quarantine or retirement.
8.6 Repair and maintenance: raise a repair request; assign a service provider; record repair cost; track warranty service; issue a temporary replacement;
record repair completion; return the asset to the employee.
8.7 Audit: physical asset verification; employee-wise asset reconciliation; missing asset detection; asset movement history; asset condition report;
warranty expiry alert; asset replacement planning; depreciation tracking where integrated with accounting.

## 9. HR analytics and reports
Employee document report (available and missing documents); announcement report (views and acknowledgments); feedback report (submissions and resolutions);
grievance report (confidential complaint monitoring); resignation report (resignations and notice periods); exit clearance report (pending clearances);
settlement report (final salary and payment status); asset inventory report (all company-owned assets); employee asset report (employee-wise allocation);
asset damage report (damaged and missing assets); asset warranty report (expiring warranties).

## 10. Updated HR sidebar structure
Human Resources
- Employee Engagement: Company News & Announcements; Company Events; Employee Feedback; Complaints & Grievances
- Employee Management: Employee Directory; Employee Documents; Document Templates; Payroll & Payslips
- Exit Management: Resignations; Notice Period Tracking; Exit Clearance; Exit Interviews; Full & Final Settlement; Relieving & Experience Letters
- Asset Management: Asset Dashboard; Asset Inventory; Asset Assignment; Asset Returns; Repair & Maintenance; Asset Audit
- Administration: HR Reports; HR Policies; Roles & Permissions; Audit History

## 11. Integration with existing modules
Attendance: final salary calculation. Leave management: eligible leave encashment. Payroll: salary and settlement records. Finance: approved settlement
payments. Inventory: company asset tracking. CRM: customer handover during employee exit. Task management: exit clearance and work handover. User management:
employee onboarding and access revocation. Notification system: announcements and HR alerts.

## Final access rule (the owner's)
Only HR and Super Admin can initiate, manage, approve, modify and complete HR administrative processes; all other accounts are strictly restricted.
Mandatory backend security: hide the HR module from the sidebars of unauthorised accounts; restrict HR pages and API endpoints to the HR and Super Admin roles;
prevent unauthorised direct URL access; protect employee documents and attachments; restrict confidential data exports; record all HR administrative
activities in audit logs; prevent other users from granting themselves HR permissions. Regular employees: view company news and announcements, view company
events and invitations, submit feedback to HR and Super Admin, submit confidential complaints to HR and Super Admin. They must not have access to the HR
administrative module, other employees' submissions, confidential documents or internal HR processing workflows. Vendors, distributors, dealers and end
customers must not see even these internal employee communication pages.
