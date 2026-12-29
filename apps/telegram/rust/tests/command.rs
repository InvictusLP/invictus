use invictus_telegram::command::{Command, command_of};

#[test]
fn supports_exact_legacy_command_shape_and_suffix() {
    assert!(matches!(
        command_of("/sTaTus@Invictus_42\u{feff}"),
        Some(Command::Status)
    ));
    assert!(matches!(command_of("/HELP\r\n"), Some(Command::Help)));
    assert!(matches!(command_of("/start"), Some(Command::Start)));
    assert!(matches!(command_of("/menu"), Some(Command::Status)));
    assert!(matches!(command_of("23456789"), Some(Command::Link(_))));
    for input in [
        " /status",
        "/status 42",
        "/help@!",
        "/status@雪",
        "/status\u{85}",
        "/status@x@y",
        "/status@",
        "/status\u{200b}",
        "start 23456789",
        "hi /start 23456789",
        "/start 1234567",
        "/start 123456789",
        "/start 2345678!",
        "/start 2345 6789",
        "/start １２３４５６７８",
    ] {
        assert!(command_of(input).is_none(), "unexpected command: {input:?}");
    }
}

#[test]
fn emits_a_normalized_candidate_without_narrowing_legacy_admission() {
    for (input, expected) in [
        ("/start 23456789", "23456789"),
        ("/start abcdefgh", "ABCDEFGH"),
        ("/START@invictus_bot\u{a0}2abc3456\u{3000}", "2ABC3456"),
        ("/start\u{feff}ilou2345 ", "ILOU2345"),
    ] {
        let Some(Command::Link(code)) = command_of(input) else {
            panic!("link command not recognized")
        };
        assert_eq!(code.as_str(), expected);
    }
}
