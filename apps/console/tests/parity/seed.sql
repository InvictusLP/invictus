INSERT INTO network.chains (chain_no,caip2,slug,vm,name,confirmations,reorg_window,sign_window_ms)
 VALUES (1,'eip155:8453','base','evm','Base',1,64,20000),(2,'eip155:1','ethereum','evm','Ethereum',1,64,20000);
INSERT INTO network.explorers (chain_no,name,rank,tx_url,address_url)
 VALUES (1,'Scan',1,'https://example.test/{hash}','https://example.test/{address}');
INSERT INTO network.heads (chain_no,latest_block,updated_at) VALUES (1,9007199254740993,now()-interval '40 seconds');
INSERT INTO network.checkpoints (chain_no,dataset,scope,cursor_block,updated_at)
 VALUES (1,'swaps','',9007199254740991,now()),(2,'pools','',100,now());
INSERT INTO network.rpc_health (chain_no,provider,name,latency_ms,checked_at)
 VALUES (1,'alpha','Alpha',42,now()),(1,'beta','Beta',NULL,now());
INSERT INTO network.rpc_usage (bucket,chain_no,provider,method,purpose,requests,errors)
 VALUES (date_trunc('hour',now(),'UTC')-interval '1 hour',1,'alpha','eth_call','live',3,1);
INSERT INTO dex.protocols (protocol_id,slug,name) OVERRIDING SYSTEM VALUE VALUES (1,'uniswap','Uniswap');
INSERT INTO dex.variants (variant_id,protocol_id,slug,vm,family,pool_model,position_model,fee_kind,fees_accrue)
 OVERRIDING SYSTEM VALUE VALUES (1,1,'v3','evm','tick','contract','nft','fixed','claimable');
INSERT INTO dex.deployments (deployment_id,chain_no,vm,variant_id,slug,official_source)
 OVERRIDING SYSTEM VALUE VALUES (1,1,'evm',1,'base','docs');
INSERT INTO dex.hooks (deployment_id,address,permissions,returns_delta)
 VALUES (1,decode(repeat('ab',20),'hex'),3,false);
INSERT INTO execution.action_flags (deployment_id,action,enabled,cycle_ref,set_by)
 SELECT 1,'deposit',true,'test',id FROM console.maintainers WHERE role='operator';
INSERT INTO asset.tokens (chain_no,vm,standard,address,decimals,symbol,name)
 VALUES (1,'evm','erc20',decode(repeat('cd',20),'hex'),6,'TEST','Test token');
INSERT INTO asset.list_entries (list,token_id) SELECT 'verified',token_id FROM asset.tokens;
INSERT INTO system.checks (deployment_id,name,at_block,checked,mismatches) VALUES (1,'pool_state',9007199254740993,300,201);
INSERT INTO system.check_mismatches (check_id,subject,field,stored,onchain)
 SELECT 1,'pool-'||i,'balance',NULL,'9007199254740993' FROM generate_series(1,201) i;
INSERT INTO users.invitations (code_hash,created_by) SELECT sha256('test'),id FROM console.maintainers WHERE role='viewer';
INSERT INTO users.access_rules (effect,subject_kind,subject,reason,created_by)
 SELECT 'ban','identity','example','test',id FROM console.maintainers WHERE role='operator';
INSERT INTO content.announcements (release_version) VALUES ('v1');
INSERT INTO content.banners (level,message,starts_at,link_label,link_url) VALUES ('info','Test',now(),'Read','/test');
INSERT INTO system.settings_history (key,revision,value,changed_by,reason)
 SELECT 'console.analytics',9007199254740993,'{"windowDays":2}',id,'test' FROM console.maintainers WHERE role='operator';
INSERT INTO system.outbox (topic,key,payload) VALUES ('alerts','a','{}'),('alerts','b','{}');
INSERT INTO system.inbound_webhooks (provider,event_id,received_at) VALUES ('privy','e1',now());
INSERT INTO users.principals (id) VALUES ('11111111-1111-4111-8111-111111111111'),('22222222-2222-4222-8222-222222222222');
INSERT INTO users.consents (id,principal_id,kind,text_version) SELECT id,id,'public_profile','v1' FROM users.principals;
INSERT INTO social.traders (principal_id,alias,consent_id,listed_at)
 SELECT id,'test_'||left(id::text,3),id,date_trunc('second',now()) FROM users.principals;
INSERT INTO compliance.suspensions (principal_id,reason,opened_at) SELECT id,'test',date_trunc('second',now()) FROM users.principals;
INSERT INTO compliance.screenings (vm,address,purpose,matched,checked_at) VALUES
 ('evm',decode(repeat('01',20),'hex'),'link',true,date_trunc('second',now())),
 ('svm',decode(repeat('00',31)||'01','hex'),'recipient',true,date_trunc('second',now())),
 ('evm',decode(repeat('02',20),'hex'),'link',false,now());
INSERT INTO compliance.sanctioned_addresses (vm,address,list_entry,listed_on,refreshed_at)
 VALUES ('evm',decode(repeat('01',20),'hex'),'test','2024-01-02',now());
INSERT INTO alert.notifications (principal_id,kind,title) SELECT id,'info','test' FROM users.principals;
INSERT INTO alert.deliveries (principal_id,notification_id,channel,status,error,acked_at)
 SELECT principal_id,id,'telegram',CASE WHEN left(principal_id::text,1)='1' THEN 'failed' ELSE 'pending' END,
 CASE WHEN left(principal_id::text,1)='1' THEN 'delivery failed' END,
 CASE WHEN left(principal_id::text,1)='1' THEN now() END FROM alert.notifications;
INSERT INTO wallet.wallets (principal_id,vm,address,kind,origin)
 VALUES ('11111111-1111-4111-8111-111111111111','evm',decode(repeat('aa',20),'hex'),'embedded','created');
INSERT INTO execution.operations (public_id,principal_id,wallet_id,kind,status,summary,request,updated_at)
 SELECT 'stuck-old-'||i,principal_id,id,'swap','pending','s','{}',now()-interval '2 hours'
 FROM wallet.wallets,generate_series(1,2) i;
SELECT audit.append('maintainer',id,'read.test','test','{}',NULL) FROM console.maintainers WHERE role='operator';
