package com.kbdemo.kbassistant.permission;

public enum Role {
    KB_READER(1),
    KB_CONTRIBUTOR(2),
    KB_ADMIN(3);

    private final int rank;

    Role(int rank) {
        this.rank = rank;
    }

    public boolean atLeast(Role other) {
        return this.rank >= other.rank;
    }
}
