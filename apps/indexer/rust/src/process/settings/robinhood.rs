use super::*;

#[test]
fn robinhood_starts_at_the_range_its_public_nodes_take() {
    let range = |rows: &[(&str, &str)]| {
        let rows = rows.iter().map(|(k, v)| ((*k).into(), (*v).into()));
        let snapshot = resolve(rows.collect(), &mut BTreeSet::new()).unwrap();
        snapshot.settings.cadence("eip155:4663").max_range
    };
    assert_eq!(range(&[]).unwrap().get(), 100);
    let wider = r#"{"eip155:4663":{"maxRange":200}}"#;
    assert_eq!(range(&[("indexer.evm", wider)]).unwrap().get(), 200);
}
