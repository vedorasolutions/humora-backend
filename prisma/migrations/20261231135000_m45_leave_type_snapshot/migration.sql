UPDATE leave_rule r SET config = r.config || jsonb_build_object(
 'typeSnapshot', jsonb_build_object('name',t.name,'code',t.code,'paid',t.paid,'allocated',t.allocated)
)
FROM leave_type t
WHERE r.tenant_id=t.tenant_id AND r."typeId"=t.id AND NOT (r.config ? 'typeSnapshot');
