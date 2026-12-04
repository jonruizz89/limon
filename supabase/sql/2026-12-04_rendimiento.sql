-- Rendimiento (avisos de Supabase del 4/12/2026). Sin cambios de permisos: mismas reglas, solo más rápidas.
-- 1) Políticas RLS: auth.uid() envuelto en (select ...) para que Postgres lo calcule una vez por consulta y no por fila.
-- 2) Índices para las claves foráneas que no tenían (borrados y joins por esa columna).
-- Aplicado en «Limon» (producción). Para «Limon pruebas» se puede ejecutar igual: todo es idempotente.
begin;
alter policy activity_insert on public.activity with check (((((select auth.uid()) IS NULL) AND (user_id IS NULL) AND (device IS NOT NULL)) OR ((user_id = (select auth.uid())) AND (device IS NULL) AND (EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = (select auth.uid())) AND (p.analytics IS TRUE)))))));
alter policy activity_own on public.activity using ((user_id = (select auth.uid())));
alter policy "follows: ver las mías" on public.follows using (((follower = (select auth.uid())) OR (followee = (select auth.uid()))));
alter policy "votos: quitar mi voto" on public.idea_votes using ((user_id = (select auth.uid())));
alter policy "votos: ver los míos" on public.idea_votes using ((user_id = (select auth.uid())));
alter policy "votos: votar" on public.idea_votes with check ((user_id = (select auth.uid())));
alter policy "ideas: con cuenta se proponen" on public.ideas with check (((author = (select auth.uid())) AND (status = 'pendiente'::text) AND (admin_note IS NULL)));
alter policy "ideas: el autor borra" on public.ideas using (((author = (select auth.uid())) OR is_admin()));
alter policy "ideas: el autor edita mientras es nueva" on public.ideas using (((author = (select auth.uid())) AND (status = 'pendiente'::text))) with check (((author = (select auth.uid())) AND (status = 'pendiente'::text) AND (admin_note IS NULL)));
alter policy "ideas: todos leen las visibles" on public.ideas using (((status <> ALL (ARRAY['oculta'::text, 'pendiente'::text])) OR (author = (select auth.uid())) OR is_admin()));
alter policy "list_follows: propio" on public.list_follows using ((user_id = (select auth.uid()))) with check ((user_id = (select auth.uid())));
alter policy "items: el dueño añade" on public.list_items with check ((EXISTS ( SELECT 1 FROM user_lists l WHERE ((l.id = list_items.list_id) AND (l.owner = (select auth.uid()))))));
alter policy "items: el dueño quita" on public.list_items using ((EXISTS ( SELECT 1 FROM user_lists l WHERE ((l.id = list_items.list_id) AND (l.owner = (select auth.uid()))))));
alter policy "items: ver si la lista se ve" on public.list_items using ((EXISTS ( SELECT 1 FROM user_lists l WHERE ((l.id = list_items.list_id) AND (l.is_public OR (l.owner = (select auth.uid())))))));
alter policy "invites: el dueño borra" on public.plan_invites using ((owner = (select auth.uid())));
alter policy "invites: el dueño crea" on public.plan_invites with check ((owner = (select auth.uid())));
alter policy "invites: el dueño ve las suyas" on public.plan_invites using ((owner = (select auth.uid())));
alter policy "rsvps: cada uno ve las suyas" on public.plan_rsvps using ((user_id = (select auth.uid())));
alter policy "rsvps: el dueño de la invitación las ve" on public.plan_rsvps using ((EXISTS ( SELECT 1 FROM plan_invites i WHERE ((i.id = plan_rsvps.invite_id) AND (i.owner = (select auth.uid()))))));
alter policy push_own_insert on public.push_subscriptions with check ((user_id = (select auth.uid())));
alter policy push_own_remove on public.push_subscriptions using ((user_id = (select auth.uid())));
alter policy push_own_select on public.push_subscriptions using ((user_id = (select auth.uid())));
alter policy push_own_update on public.push_subscriptions using ((user_id = (select auth.uid()))) with check ((user_id = (select auth.uid())));
alter policy "topic_follows: propio" on public.topic_follows using ((user_id = (select auth.uid()))) with check ((user_id = (select auth.uid())));
alter policy "listas: borrar propias" on public.user_lists using ((owner = (select auth.uid())));
alter policy "listas: crear propias" on public.user_lists with check ((owner = (select auth.uid())));
alter policy "listas: editar propias" on public.user_lists using ((owner = (select auth.uid()))) with check ((owner = (select auth.uid())));
alter policy "listas: ver públicas o propias" on public.user_lists using ((is_public OR (owner = (select auth.uid()))));

create index if not exists ai_usage_user_id_fk_idx on public.ai_usage (user_id);
create index if not exists coverage_gaps_city_id_fk_idx on public.coverage_gaps (city_id);
create index if not exists submitted_events_owner_fk_idx on public.submitted_events (owner);
create index if not exists submitted_events_city_id_fk_idx on public.submitted_events (city_id);
create index if not exists submitted_events_event_id_fk_idx on public.submitted_events (event_id);
create index if not exists plan_invites_event_id_fk_idx on public.plan_invites (event_id);
create index if not exists plan_rsvps_user_id_fk_idx on public.plan_rsvps (user_id);
create index if not exists list_items_event_id_fk_idx on public.list_items (event_id);
create index if not exists list_follows_list_id_fk_idx on public.list_follows (list_id);
create index if not exists ideas_author_fk_idx on public.ideas (author);
create index if not exists idea_votes_user_id_fk_idx on public.idea_votes (user_id);
create index if not exists cities_parent_fk_idx on public.cities (parent);
create index if not exists app_opens_city_id_fk_idx on public.app_opens (city_id);
create index if not exists newsletter_subs_city_id_fk_idx on public.newsletter_subs (city_id);
commit;
