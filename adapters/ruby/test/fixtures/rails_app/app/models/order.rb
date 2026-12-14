class Order < ApplicationRecord
  include Auditable

  has_many :line_items
  has_many :tags, through: :taggings
  belongs_to :customer, class_name: "Billing::Account"
  belongs_to :owner, polymorphic: true

  def total
    line_items.sum(&:price)
  end
end
