# BI demand management with Redmine

A company-wide rollout of Redmine as the single intake channel for the Business Intelligence team. Dashboard features, data automation flows, fixes and errors are logged as tickets, each classified as Defeito (bug), Funcionalidade (feature), Suporte (support) or Épico (epic), and the wiki works as a shared knowledge base where departments record lessons learned and align business rules.

![Architecture](docs/architecture.drawio.svg)

*The diagram is a `.drawio.svg`: it shows as an image here and opens as an editable diagram in [draw.io](https://www.drawio.com/).*

## How it works

| Layer | What was set up |
|---|---|
| Host | A Windows Server 2022 machine runs every component: Redmine, its Ruby runtime, PostgreSQL and the attachments folder. |
| Application | Redmine, a Ruby on Rails application, answered by its built-in Rails server on the server's IP and port, with an inbound firewall rule for that port. |
| Readable address | Each user's hosts file maps a readable name to the server's IP, and Redmine's host name setting uses that name, so links in emails never show the IP. |
| Notifications | `config/configuration.yml` sends email through Microsoft 365 SMTP (port 587, STARTTLS) as a mailbox created only for Redmine. Ticket authors, assignees and watchers get an email whenever a ticket is created or updated. |
| Knowledge | The wiki holds lessons learned and agreed business rules, with a draw.io plugin for diagrams inside wiki pages. |

## Rollout steps

1. Install Ruby with RubyInstaller and its DevKit, then Bundler.
2. Install PostgreSQL and create the `redmine` database and its user.
3. Unpack Redmine and point `config/database.yml` to PostgreSQL.
4. `bundle install` for the production gems, including `pg`.
5. `rake generate_secret_token`, then `rake db:migrate` in production.
6. `rake redmine:load_default_data`, then set up the trackers, including Épico.
7. Add the draw.io plugin to `plugins/` and run `rake redmine:plugins:migrate`.
8. Configure SMTP in `config/configuration.yml` with the dedicated mailbox.
9. Start the Rails server on the server's IP and port.
10. Allow that port in Windows Defender Firewall.
11. Map the readable name to the server's IP in each user's hosts file.
12. Set the host name, emission email and notified events in Administration → Settings.

## Video

[Watch the walkthrough on YouTube](https://www.youtube.com/watch?v=5haUI_Hu1CE) (12 minutes, in Portuguese): how to choose the right ticket type, open a complete ticket, follow its progress and use the wiki.

## Built with

Redmine · Ruby on Rails · PostgreSQL · draw.io wiki plugin · Microsoft 365 SMTP · Windows Server 2022
